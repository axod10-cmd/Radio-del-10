import { useState, useCallback, useRef, useEffect } from 'react'
import { Room, RoomEvent, Track, createLocalTracks } from 'livekit-client'
import { LIVEKIT_URL, requestLiveKitToken } from '../lib/livekit'
import { supabase } from '../lib/supabase'
import { saveLocalRecording, type RecordingWithChannel } from '../lib/localRecordings'
import { useAuth } from '../context/AuthContext'
import type { Broadcast } from '../types/database'

interface UseBroadcastReturn {
  // State
  isConnected: boolean
  isBroadcasting: boolean
  isMicEnabled: boolean
  audioLevel: number
  duration: number
  listenerCount: number
  connectionState: string
  currentBroadcast: Broadcast | null
  lastSavedRecording: RecordingWithChannel | null
  isRecording: boolean
  error: string | null

  // Mic
  availableMics: MediaDeviceInfo[]
  selectedMicId: string | null
  setSelectedMicId: (id: string) => void
  testMic: () => Promise<void>
  stopMicTest: () => void
  isTesting: boolean

  // Actions
  startBroadcast: (channelId: string, programId?: string, title?: string) => Promise<void>
  stopBroadcast: () => Promise<void>
  toggleMic: () => void
}

export function useBroadcast(): UseBroadcastReturn {
  const { profile } = useAuth()
  const roomRef = useRef<Room | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const animationFrameRef = useRef<number | null>(null)
  const testStreamRef = useRef<MediaStream | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const recordingStreamRef = useRef<MediaStream | null>(null)
  const recordedChunksRef = useRef<Blob[]>([])
  const durationRef = useRef(0)

  const [isConnected, setIsConnected] = useState(false)
  const [isBroadcasting, setIsBroadcasting] = useState(false)
  const [isMicEnabled, setIsMicEnabled] = useState(true)
  const [audioLevel, setAudioLevel] = useState(0)
  const [duration, setDuration] = useState(0)
  const [listenerCount, setListenerCount] = useState(0)
  const [connectionState, setConnectionState] = useState('disconnected')
  const [currentBroadcast, setCurrentBroadcast] = useState<Broadcast | null>(null)
  const [lastSavedRecording, setLastSavedRecording] = useState<RecordingWithChannel | null>(null)
  const [isRecording, setIsRecording] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [availableMics, setAvailableMics] = useState<MediaDeviceInfo[]>([])
  const [selectedMicId, setSelectedMicId] = useState<string | null>(null)
  const [isTesting, setIsTesting] = useState(false)

  // Enumerate microphones
  useEffect(() => {
    async function getMics() {
      try {
        await navigator.mediaDevices.getUserMedia({ audio: true })
        const devices = await navigator.mediaDevices.enumerateDevices()
        const mics = devices.filter((d) => d.kind === 'audioinput')
        setAvailableMics(mics)
        if (mics.length > 0 && !selectedMicId) {
          setSelectedMicId(mics[0].deviceId)
        }
      } catch {
        setError('No se pudo acceder al micrófono. Verificá los permisos del navegador.')
      }
    }
    getMics()
  }, [])

  // Audio level monitoring
  const monitorAudioLevel = useCallback((stream: MediaStream) => {
    const audioContext = new AudioContext()
    const analyser = audioContext.createAnalyser()
    const source = audioContext.createMediaStreamSource(stream)
    analyser.fftSize = 256
    source.connect(analyser)

    audioContextRef.current = audioContext
    analyserRef.current = analyser

    const dataArray = new Uint8Array(analyser.frequencyBinCount)

    function updateLevel() {
      if (!analyserRef.current) return
      analyserRef.current.getByteFrequencyData(dataArray)
      const average = dataArray.reduce((sum, val) => sum + val, 0) / dataArray.length
      setAudioLevel(Math.round((average / 255) * 100))
      animationFrameRef.current = requestAnimationFrame(updateLevel)
    }
    updateLevel()
  }, [])

  // Test microphone
  const testMic = useCallback(async () => {
    try {
      stopMicTest()
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: selectedMicId ? { exact: selectedMicId } : undefined,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      testStreamRef.current = stream
      monitorAudioLevel(stream)
      setIsTesting(true)
    } catch {
      setError('No se pudo acceder al micrófono')
    }
  }, [selectedMicId, monitorAudioLevel])

  const stopMicTest = useCallback(() => {
    if (testStreamRef.current) {
      testStreamRef.current.getTracks().forEach((t) => t.stop())
      testStreamRef.current = null
    }
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current)
      animationFrameRef.current = null
    }
    if (audioContextRef.current) {
      audioContextRef.current.close()
      audioContextRef.current = null
      analyserRef.current = null
    }
    setAudioLevel(0)
    setIsTesting(false)
  }, [])

  const startAudioRecording = useCallback((sourceTrack: MediaStreamTrack) => {
    try {
      if (typeof MediaRecorder === 'undefined') return
      const clonedTrack = sourceTrack.clone()
      const recStream = new MediaStream([clonedTrack])
      recordingStreamRef.current = recStream
      recordedChunksRef.current = []

      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
      ]
      const mimeType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t))
      const recorder = mimeType
        ? new MediaRecorder(recStream, { mimeType })
        : new MediaRecorder(recStream)

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data)
        }
      }

      recorder.start(1000)
      mediaRecorderRef.current = recorder
      setIsRecording(true)
    } catch (recErr) {
      console.warn('Could not start local audio recording:', recErr)
    }
  }, [])

  const stopAudioRecording = useCallback(async (): Promise<Blob | null> => {
    const recorder = mediaRecorderRef.current
    if (!recorder) {
      setIsRecording(false)
      return null
    }

    const blob = await new Promise<Blob | null>((resolve) => {
      const mime = recorder.mimeType || 'audio/webm'
      if (recorder.state === 'inactive') {
        const chunks = recordedChunksRef.current
        resolve(chunks.length > 0 ? new Blob(chunks, { type: mime }) : null)
        return
      }
      recorder.onstop = () => {
        const chunks = recordedChunksRef.current
        resolve(chunks.length > 0 ? new Blob(chunks, { type: mime }) : null)
      }
      try {
        recorder.stop()
      } catch {
        resolve(null)
      }
    })

    mediaRecorderRef.current = null
    recordedChunksRef.current = []
    if (recordingStreamRef.current) {
      recordingStreamRef.current.getTracks().forEach((t) => t.stop())
      recordingStreamRef.current = null
    }
    setIsRecording(false)
    return blob
  }, [])

  // Start broadcast
  const startBroadcast = useCallback(
    async (channelId: string, programId?: string, title?: string) => {
      if (!profile) {
        setError('Debés iniciar sesión para transmitir')
        return
      }

      stopMicTest()
      setError(null)
      setLastSavedRecording(null)
      setConnectionState('connecting')

      try {
        // Check for existing live broadcast if Supabase is connected
        const isDemo = profile.id.startsWith('demo-')
        if (!isDemo) {
          try {
            const { data: existingBroadcast } = await supabase
              .from('broadcasts')
              .select('id')
              .eq('status', 'live')
              .maybeSingle()

            if (existingBroadcast) {
              const { data: settings } = await supabase
                .from('radio_settings')
                .select('allow_simultaneous_broadcasts')
                .limit(1)
                .maybeSingle()

              if (!settings?.allow_simultaneous_broadcasts) {
                setError('Ya hay una transmisión en curso. No se permiten transmisiones simultáneas.')
                setConnectionState('disconnected')
                return
              }
            }
          } catch (e) {
            console.warn('Could not query existing broadcasts:', e)
          }
        }

        const roomName = `radio-${channelId}`
        let broadcast: Broadcast | null = null

        // Try creating broadcast record in Supabase
        if (!isDemo) {
          try {
            const { data: dbData, error: dbError } = await supabase
              .from('broadcasts')
              .insert({
                channel_id: channelId,
                program_id: programId || null,
                started_by: profile.id,
                title: title || 'Transmisión en vivo',
                status: 'live',
                livekit_room_name: roomName,
              })
              .select()
              .single()

            if (!dbError && dbData) {
              broadcast = dbData
            }
          } catch (e) {
            console.warn('Could not insert broadcast in Supabase:', e)
          }
        }

        // Fallback to local broadcast session if demo or database insert failed
        if (!broadcast) {
          broadcast = {
            id: 'broadcast-' + Date.now(),
            channel_id: channelId,
            program_id: programId || null,
            started_by: profile.id,
            title: title || 'Transmisión en vivo',
            status: 'live',
            listener_count: 1,
            livekit_room_name: roomName,
            started_at: new Date().toISOString(),
            ended_at: null,
            duration_seconds: 0,
          }
        }

        // Update program status if linked
        if (programId && !isDemo) {
          try {
            await supabase
              .from('programs')
              .update({ status: 'live' })
              .eq('id', programId)
          } catch {}
        }

        // Connect to LiveKit WebRTC room
        let livekitConnected = false
        if (LIVEKIT_URL) {
          try {
            const token = await requestLiveKitToken({
              roomName,
              participantName: profile.display_name || 'Locutor',
              participantIdentity: profile.id || `locutor-${Date.now()}`,
              canPublish: true,
            })

            const room = new Room({
              audioCaptureDefaults: {
                deviceId: selectedMicId || undefined,
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
            })

            room.on(RoomEvent.Disconnected, () => {
              setIsConnected(false)
              setConnectionState('disconnected')
            })

            room.on(RoomEvent.Reconnecting, () => {
              setConnectionState('reconnecting')
            })

            room.on(RoomEvent.Reconnected, () => {
              setConnectionState('connected')
            })

            room.on(RoomEvent.ParticipantConnected, () => {
              setListenerCount(room.remoteParticipants.size)
            })

            room.on(RoomEvent.ParticipantDisconnected, () => {
              setListenerCount(room.remoteParticipants.size)
            })

            await room.connect(LIVEKIT_URL, token)

            const tracks = await createLocalTracks({
              audio: {
                deviceId: selectedMicId || undefined,
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
              video: false,
            })

            for (const track of tracks) {
              await room.localParticipant.publishTrack(track)
              if (track.kind === Track.Kind.Audio) {
                const mediaStream = new MediaStream([track.mediaStreamTrack])
                monitorAudioLevel(mediaStream)
                startAudioRecording(track.mediaStreamTrack)
              }
            }

            roomRef.current = room
            livekitConnected = true
          } catch (lkErr) {
            console.warn('LiveKit connection error:', lkErr)
          }
        }

        // If LiveKit room is not connected (e.g. offline server), activate local microphone capture
        if (!livekitConnected) {
          try {
            const stream = await navigator.mediaDevices.getUserMedia({
              audio: {
                deviceId: selectedMicId || undefined,
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
            })
            testStreamRef.current = stream
            monitorAudioLevel(stream)
            const audioTrack = stream.getAudioTracks()[0]
            if (audioTrack) {
              startAudioRecording(audioTrack)
            }
          } catch (micErr) {
            console.error('Microphone capture error:', micErr)
          }
        }

        // Inform central broadcast server for cross-device synchronization
        try {
          const apiRes = await fetch('/api/broadcast', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'start',
              channelId,
              title: title || 'Transmisión en vivo',
              roomName,
              id: broadcast.id,
            }),
          })
          if (apiRes.ok) {
            const apiData = await apiRes.json()
            if (apiData.broadcast) {
              broadcast = { ...broadcast, ...apiData.broadcast }
            }
          }
        } catch (err) {
          console.warn('Could not notify broadcast API:', err)
        }

        setCurrentBroadcast(broadcast)
        setIsConnected(true)
        setIsBroadcasting(true)
        setConnectionState('connected')
        durationRef.current = 0
        setDuration(0)
        setListenerCount(roomRef.current ? roomRef.current.remoteParticipants.size : 0)

        // Synchronize with RadioContext and local storage
        localStorage.setItem(
          'radio10_active_broadcast',
          JSON.stringify({
            broadcast,
            channelId,
            startedAt: Date.now(),
          })
        )
        window.dispatchEvent(new CustomEvent('radio_broadcast_change', { detail: broadcast }))

        // Start duration timer
        if (timerRef.current) {
          clearInterval(timerRef.current)
        }
        timerRef.current = setInterval(() => {
          durationRef.current += 1
          setDuration(durationRef.current)
        }, 1000)
      } catch (err) {
        console.error('Broadcast error:', err)
        setError(err instanceof Error ? err.message : 'Error al iniciar la transmisión')
        setConnectionState('disconnected')
      }
    },
    [profile, selectedMicId, monitorAudioLevel, stopMicTest, startAudioRecording]
  )

  // Stop broadcast
  const stopBroadcast = useCallback(async () => {
    try {
      const broadcastSnapshot = currentBroadcast
      const finalDuration = durationRef.current

      // Stop timer
      if (timerRef.current) {
        clearInterval(timerRef.current)
        timerRef.current = null
      }

      // Stop animation frame
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current)
        animationFrameRef.current = null
      }

      // Finalize recording BEFORE stopping audio tracks
      const recordedBlob = await stopAudioRecording()
      if (recordedBlob && recordedBlob.size > 0 && broadcastSnapshot) {
        try {
          const savedRec = await saveLocalRecording({
            broadcastId: broadcastSnapshot.id,
            channelId: broadcastSnapshot.channel_id,
            title: broadcastSnapshot.title || 'Transmisión Escolar en Vivo',
            durationSeconds: Math.max(1, finalDuration),
            blob: recordedBlob,
          })
          setLastSavedRecording(savedRec)

          // Best-effort Supabase upload if database/storage is reachable
          if (!broadcastSnapshot.id.startsWith('broadcast-')) {
            try {
              const filePath = `${broadcastSnapshot.channel_id}/${savedRec.id}.webm`
              const { error: uploadErr } = await supabase.storage
                .from('recordings')
                .upload(filePath, recordedBlob, { contentType: recordedBlob.type || 'audio/webm' })

              if (!uploadErr) {
                const { data: urlData } = supabase.storage.from('recordings').getPublicUrl(filePath)
                await supabase.from('recordings').insert({
                  broadcast_id: broadcastSnapshot.id,
                  program_id: broadcastSnapshot.program_id,
                  channel_id: broadcastSnapshot.channel_id,
                  title: savedRec.title,
                  file_path: filePath,
                  file_url: urlData.publicUrl,
                  file_size_bytes: recordedBlob.size,
                  duration_seconds: Math.max(1, finalDuration),
                  status: 'ready',
                  is_published: false,
                })
              }
            } catch {}
          }
        } catch (saveErr) {
          console.warn('Could not save recording:', saveErr)
        }
      }

      // Disconnect from LiveKit
      if (roomRef.current) {
        roomRef.current.disconnect()
        roomRef.current = null
      }

      // Clean up audio monitoring
      if (audioContextRef.current) {
        audioContextRef.current.close()
        audioContextRef.current = null
        analyserRef.current = null
      }

      if (testStreamRef.current) {
        testStreamRef.current.getTracks().forEach((t) => t.stop())
        testStreamRef.current = null
      }

      localStorage.removeItem('radio10_active_broadcast')
      window.dispatchEvent(new CustomEvent('radio_broadcast_change', { detail: null }))

      // Notify central broadcast server
      try {
        await fetch('/api/broadcast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'stop',
            roomName: broadcastSnapshot?.livekit_room_name,
          }),
        })
      } catch (err) {
        console.warn('Could not notify broadcast stop:', err)
      }

      // Update broadcast record
      if (broadcastSnapshot && !broadcastSnapshot.id.startsWith('broadcast-')) {
        try {
          await supabase
            .from('broadcasts')
            .update({
              status: 'ended',
              ended_at: new Date().toISOString(),
              duration_seconds: finalDuration,
            })
            .eq('id', broadcastSnapshot.id)

          // Update program status if linked
          if (broadcastSnapshot.program_id) {
            await supabase
              .from('programs')
              .update({ status: 'completed' })
              .eq('id', broadcastSnapshot.program_id)
          }
        } catch {}
      }

      setIsConnected(false)
      setIsBroadcasting(false)
      setIsMicEnabled(true)
      setAudioLevel(0)
      durationRef.current = 0
      setDuration(0)
      setListenerCount(0)
      setConnectionState('disconnected')
      setCurrentBroadcast(null)
    } catch (err) {
      console.error('Error stopping broadcast:', err)
      setError('Error al finalizar la transmisión')
    }
  }, [currentBroadcast, stopAudioRecording])

  // Toggle mic
  const toggleMic = useCallback(() => {
    const enabled = !isMicEnabled
    if (roomRef.current) {
      roomRef.current.localParticipant.setMicrophoneEnabled(enabled)
    }
    if (testStreamRef.current) {
      testStreamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = enabled
      })
    }
    if (recordingStreamRef.current) {
      recordingStreamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = enabled
      })
    }
    setIsMicEnabled(enabled)
    if (!enabled) setAudioLevel(0)
  }, [isMicEnabled])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current)
      if (roomRef.current) roomRef.current.disconnect()
      if (audioContextRef.current) audioContextRef.current.close()
      if (testStreamRef.current) testStreamRef.current.getTracks().forEach((t) => t.stop())
      if (recordingStreamRef.current) recordingStreamRef.current.getTracks().forEach((t) => t.stop())
    }
  }, [])

  return {
    isConnected,
    isBroadcasting,
    isMicEnabled,
    audioLevel,
    duration,
    listenerCount,
    connectionState,
    currentBroadcast,
    lastSavedRecording,
    isRecording,
    error,
    availableMics,
    selectedMicId,
    setSelectedMicId,
    testMic,
    stopMicTest,
    isTesting,
    startBroadcast,
    stopBroadcast,
    toggleMic,
  }
}
