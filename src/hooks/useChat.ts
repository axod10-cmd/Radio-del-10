import { useState, useEffect, useCallback, useRef } from 'react'
import { supabase } from '../lib/supabase'
import { moderateMessage } from '../lib/moderation'
import { sanitizeText, containsUrl, generateSessionId } from '../utils/sanitize'
import { CHAT_DEFAULTS } from '../config/constants'
import type { ChatMessage, ChatSettings } from '../types/database'

interface UseChatOptions {
  broadcastId: string | null
  roomName?: string | null
  chatSettings: ChatSettings | null
  isModerator?: boolean
}

interface UseChatReturn {
  messages: ChatMessage[]
  sendMessage: (content: string) => Promise<{ success: boolean; error?: string }>
  loading: boolean
  error: string | null
}

export function useChat({
  broadcastId,
  roomName,
  chatSettings,
  isModerator = false,
}: UseChatOptions): UseChatReturn {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const messageTimestamps = useRef<number[]>([])
  const lastMessage = useRef<string>('')
  const sessionId = useRef(generateSessionId())

  // Fetch & poll existing messages via /api/chat (cross-device via LiveKit room metadata)
  useEffect(() => {
    if (!broadcastId && !roomName) {
      setMessages([])
      return
    }

    let cancelled = false
    setLoading(true)

    const fetchMessages = async () => {
      try {
        const params = new URLSearchParams()
        if (roomName) params.set('roomName', roomName)
        if (broadcastId) params.set('broadcastId', broadcastId)

        const res = await fetch(`/api/chat?${params.toString()}`)
        if (res.ok && !cancelled) {
          const data = await res.json()
          if (Array.isArray(data.messages)) {
            setMessages(data.messages)
            setError(null)
            setLoading(false)
            return
          }
        }
      } catch {}

      // Secondary fallback to Supabase if available
      if (broadcastId) {
        try {
          const { data, error: fetchError } = await supabase
            .from('chat_messages')
            .select('*')
            .eq('broadcast_id', broadcastId)
            .order('created_at', { ascending: true })
            .limit(200)

          if (!cancelled && !fetchError && data) {
            setMessages(data)
            setError(null)
          }
        } catch {}
      }

      if (!cancelled) {
        setLoading(false)
      }
    }

    fetchMessages()

    // Poll every 2.5 seconds for real-time cross-device chat
    const pollInterval = setInterval(fetchMessages, 2500)

    return () => {
      cancelled = true
      clearInterval(pollInterval)
    }
  }, [broadcastId, roomName])

  const sendMessage = useCallback(
    async (content: string): Promise<{ success: boolean; error?: string }> => {
      if (!broadcastId && !roomName) {
        return { success: false, error: 'No hay transmisión activa' }
      }

      // Check chat enabled
      if (chatSettings && !chatSettings.is_enabled) {
        return { success: false, error: 'El chat está desactivado en este momento' }
      }

      const trimmed = content.trim()
      if (!trimmed) {
        return { success: false, error: 'El mensaje está vacío' }
      }

      const maxLen = chatSettings?.max_message_length || CHAT_DEFAULTS.MAX_MESSAGE_LENGTH
      if (trimmed.length > maxLen) {
        return { success: false, error: `El mensaje no puede superar los ${maxLen} caracteres` }
      }

      // Check for URLs
      if (containsUrl(trimmed)) {
        return { success: false, error: 'No se permiten enlaces en el chat' }
      }

      // Rate limiting
      const now = Date.now()
      const windowMs = (chatSettings?.rate_limit_window_seconds || CHAT_DEFAULTS.RATE_LIMIT_WINDOW_SECONDS) * 1000
      const maxMessages = chatSettings?.rate_limit_messages || CHAT_DEFAULTS.RATE_LIMIT_MESSAGES
      messageTimestamps.current = messageTimestamps.current.filter((t) => now - t < windowMs)

      if (messageTimestamps.current.length >= maxMessages) {
        return { success: false, error: 'Estás enviando mensajes demasiado rápido. Esperá un momento.' }
      }

      // Slow mode
      const slowMode = chatSettings?.slow_mode_seconds || CHAT_DEFAULTS.SLOW_MODE_SECONDS
      if (slowMode > 0 && messageTimestamps.current.length > 0) {
        const lastTs = messageTimestamps.current[messageTimestamps.current.length - 1]
        const elapsed = (now - lastTs) / 1000
        if (elapsed < slowMode) {
          const wait = Math.ceil(slowMode - elapsed)
          return { success: false, error: `Modo lento activado. Esperá ${wait} segundos.` }
        }
      }

      // Duplicate message check
      if (trimmed === lastMessage.current) {
        return { success: false, error: 'No podés enviar el mismo mensaje consecutivamente' }
      }

      // Content moderation
      const moderationResult = moderateMessage(trimmed)
      if (!moderationResult.allowed) {
        try {
          await supabase.from('rejected_messages').insert({
            broadcast_id: broadcastId,
            alias: sessionStorage.getItem('chat_alias') || 'Anónimo',
            content: trimmed,
            reason: moderationResult.reason || 'Contenido inapropiado',
            matched_filter: moderationResult.matchedFilter || '',
            session_id: sessionId.current,
          })
        } catch {}
        return {
          success: false,
          error: 'Tu mensaje no pudo publicarse porque no cumple las normas de convivencia',
        }
      }

      // Sanitize
      const sanitized = sanitizeText(trimmed)
      const alias = sessionStorage.getItem('chat_alias') || 'Oyente'

      // Send to /api/chat
      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            broadcastId,
            roomName,
            alias,
            content: sanitized,
            sessionId: sessionId.current,
            isModerator,
          }),
        })

        if (res.ok) {
          const data = await res.json()
          if (data.message) {
            setMessages((prev) =>
              prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message]
            )
            messageTimestamps.current.push(now)
            lastMessage.current = trimmed
            return { success: true }
          }
        }
      } catch (err) {
        console.warn('Could not send message to /api/chat:', err)
      }

      // Fallback to Supabase if reachable
      try {
        const { error: insertError } = await supabase.from('chat_messages').insert({
          broadcast_id: broadcastId,
          alias,
          content: sanitized,
          session_id: sessionId.current,
          is_moderator: isModerator,
        })

        if (!insertError) {
          messageTimestamps.current.push(now)
          lastMessage.current = trimmed
          return { success: true }
        }
      } catch {}

      return { success: false, error: 'Error al enviar el mensaje. Intentá nuevamente.' }
    },
    [broadcastId, roomName, chatSettings, isModerator]
  )

  return { messages, sendMessage, loading, error }
}
