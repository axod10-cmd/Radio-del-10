import { RoomServiceClient } from 'livekit-server-sdk'

const LIVEKIT_HOST = 'https://radio-10-0ag5em23.livekit.cloud'
const MAX_STORED_MESSAGES = 80

// In-memory cache keyed by roomName/broadcastId for immediate fallback
const memoryChats = new Map()

function getRoomService() {
  const apiKey = process.env.LIVEKIT_API_KEY || 'APIfbsAjd4kdQYi'
  const apiSecret = process.env.LIVEKIT_API_SECRET || 'gCoF9JU9Nm6Ri7ciIkb7k6K7J2OTuM9yMvmsZG5eDTZ'
  return new RoomServiceClient(LIVEKIT_HOST, apiKey, apiSecret)
}

function parseMetadata(raw) {
  if (!raw) return {}
  try {
    return JSON.parse(raw) || {}
  } catch {
    return {}
  }
}

function findMatchingRoom(rooms, roomName, broadcastId) {
  if (roomName) {
    const exact = rooms.find((r) => r.name === roomName)
    if (exact) return exact
  }
  if (broadcastId) {
    const byId = rooms.find((r) => parseMetadata(r.metadata).broadcast?.id === broadcastId)
    if (byId) return byId
  }
  return (
    rooms.find((r) => r.numParticipants > 0 && r.name.startsWith('radio-')) ||
    rooms.find((r) => r.name.startsWith('radio-')) ||
    null
  )
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', 'true')
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,POST,DELETE')
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization'
  )

  if (req.method === 'OPTIONS') {
    return res.status(200).end()
  }

  const svc = getRoomService()

  if (req.method === 'GET') {
    const roomName = typeof req.query?.roomName === 'string' ? req.query.roomName : ''
    const broadcastId = typeof req.query?.broadcastId === 'string' ? req.query.broadcastId : ''
    const cacheKey = roomName || broadcastId || 'default'

    try {
      const rooms = await svc.listRooms()
      const room = findMatchingRoom(rooms, roomName, broadcastId)
      if (room) {
        const meta = parseMetadata(room.metadata)
        const messages = Array.isArray(meta.messages) ? meta.messages : []
        memoryChats.set(room.name, messages)
        return res.status(200).json({ messages })
      }
      return res.status(200).json({ messages: memoryChats.get(cacheKey) || [] })
    } catch (err) {
      console.error('Error reading chat messages:', err)
      return res.status(200).json({ messages: memoryChats.get(cacheKey) || [] })
    }
  }

  let body = req.body
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch {}
  }
  body = body || {}

  if (req.method === 'POST') {
    const { broadcastId, roomName, alias, content, sessionId, isModerator } = body

    const cleanAlias = typeof alias === 'string' ? alias.trim().slice(0, 30) : ''
    const cleanContent = typeof content === 'string' ? content.trim().slice(0, 300) : ''

    if (!cleanAlias || !cleanContent) {
      return res.status(400).json({ error: 'Faltan datos del mensaje' })
    }

    const message = {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      broadcast_id: broadcastId || null,
      alias: cleanAlias,
      content: cleanContent,
      is_moderator: Boolean(isModerator),
      user_id: null,
      session_id: sessionId || 'anon',
      created_at: new Date().toISOString(),
    }

    const cacheKey = roomName || broadcastId || 'default'

    try {
      const rooms = await svc.listRooms()
      let room = findMatchingRoom(rooms, roomName, broadcastId)

      if (!room) {
        const targetName = roomName || 'radio-studio'
        await svc.createRoom({
          name: targetName,
          emptyTimeout: 300,
          metadata: JSON.stringify({ messages: [message] }),
        })
        memoryChats.set(targetName, [message])
        return res.status(200).json({ success: true, message })
      }

      const meta = parseMetadata(room.metadata)
      const prevMessages = Array.isArray(meta.messages) ? meta.messages : []
      const updatedMessages = [...prevMessages, message].slice(-MAX_STORED_MESSAGES)

      await svc.updateRoomMetadata(
        room.name,
        JSON.stringify({
          ...meta,
          messages: updatedMessages,
        })
      )

      memoryChats.set(room.name, updatedMessages)
      return res.status(200).json({ success: true, message })
    } catch (err) {
      console.error('Error saving chat message to LiveKit:', err)
      const prev = memoryChats.get(cacheKey) || []
      const updated = [...prev, message].slice(-MAX_STORED_MESSAGES)
      memoryChats.set(cacheKey, updated)
      return res.status(200).json({ success: true, message })
    }
  }

  if (req.method === 'DELETE') {
    const { roomName, broadcastId, messageId } = body
    if (!messageId) {
      return res.status(400).json({ error: 'Falta messageId' })
    }

    try {
      const rooms = await svc.listRooms()
      const room = findMatchingRoom(rooms, roomName, broadcastId)
      if (room) {
        const meta = parseMetadata(room.metadata)
        const prevMessages = Array.isArray(meta.messages) ? meta.messages : []
        const updatedMessages = prevMessages.filter((m) => m.id !== messageId)
        await svc.updateRoomMetadata(
          room.name,
          JSON.stringify({ ...meta, messages: updatedMessages })
        )
        memoryChats.set(room.name, updatedMessages)
      }
      return res.status(200).json({ success: true })
    } catch (err) {
      console.error('Error deleting chat message:', err)
      return res.status(500).json({ error: 'Error al eliminar el mensaje' })
    }
  }

  return res.status(405).json({ error: 'Método no permitido' })
}
