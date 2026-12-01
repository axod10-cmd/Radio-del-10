import { RoomServiceClient } from 'livekit-server-sdk'

// In-memory cache for fast local fallback
let activeBroadcast = null

const LIVEKIT_HOST = 'https://radio-10-0ag5em23.livekit.cloud'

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

export default async function handler(req, res) {
  // CORS
  res.setHeader('Access-Control-Allow-Credentials', 'true')
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT')
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization'
  )

  if (req.method === 'OPTIONS') {
    return res.status(200).end()
  }

  const svc = getRoomService()

  if (req.method === 'POST') {
    let body = req.body
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body)
      } catch {}
    }
    body = body || {}

    if (body.action === 'start') {
      const roomName = body.roomName || `radio-${body.channelId || 'enigma-tv'}`
      activeBroadcast = {
        id: body.id || 'broadcast-' + Date.now(),
        channel_id: body.channelId || 'enigma-tv',
        title: body.title || 'Transmisión en vivo',
        livekit_room_name: roomName,
        started_at: new Date().toISOString(),
        status: 'live',
        listener_count: 0,
      }

      // Persist broadcast metadata inside LiveKit room so all Vercel instances share it
      try {
        const rooms = await svc.listRooms()
        const existingRoom = rooms.find((r) => r.name === roomName)
        if (existingRoom) {
          const prevMeta = parseMetadata(existingRoom.metadata)
          await svc.updateRoomMetadata(
            roomName,
            JSON.stringify({
              ...prevMeta,
              broadcast: activeBroadcast,
              messages: Array.isArray(prevMeta.messages) ? prevMeta.messages : [],
            })
          )
        } else {
          await svc.createRoom({
            name: roomName,
            emptyTimeout: 300,
            metadata: JSON.stringify({
              broadcast: activeBroadcast,
              messages: [],
            }),
          })
        }
      } catch (lkErr) {
        console.warn('Could not persist broadcast metadata to LiveKit:', lkErr)
      }

      return res.status(200).json({ status: 'ok', broadcast: activeBroadcast })
    }

    if (body.action === 'stop') {
      activeBroadcast = null
      try {
        if (body.roomName) {
          await svc.deleteRoom(body.roomName).catch(() => {})
        } else {
          const rooms = await svc.listRooms()
          await Promise.all(
            rooms
              .filter((r) => r.name.startsWith('radio-'))
              .map((r) => svc.deleteRoom(r.name).catch(() => {}))
          )
        }
      } catch (lkErr) {
        console.warn('Could not delete LiveKit room on stop:', lkErr)
      }
      return res.status(200).json({ status: 'ok', broadcast: null })
    }
  }

  // GET: Check active rooms in LiveKit
  try {
    const rooms = await svc.listRooms()

    // Prefer a room with connected participants, or one with recent broadcast metadata
    const liveRoom =
      rooms.find((r) => r.numParticipants > 0 && r.name.startsWith('radio-')) ||
      rooms.find((r) => r.numParticipants > 0) ||
      rooms.find((r) => {
        const meta = parseMetadata(r.metadata)
        if (!meta.broadcast?.started_at) return false
        const ageMs = Date.now() - new Date(meta.broadcast.started_at).getTime()
        return ageMs < 20000
      })

    if (liveRoom) {
      const roomName = liveRoom.name
      const meta = parseMetadata(liveRoom.metadata)
      const storedBroadcast = meta.broadcast || (activeBroadcast?.livekit_room_name === roomName ? activeBroadcast : null)
      const channelSlug = roomName.replace('radio-', '')
      const listenerCount = Math.max(0, (liveRoom.numParticipants || 1) - 1)

      const responseBroadcast = storedBroadcast
        ? {
            ...storedBroadcast,
            livekit_room_name: roomName,
            listener_count: listenerCount,
          }
        : {
            id: 'room-' + roomName,
            channel_id: channelSlug || 'enigma-tv',
            title: 'Transmisión en vivo',
            livekit_room_name: roomName,
            started_at: new Date().toISOString(),
            status: 'live',
            listener_count: listenerCount,
          }

      return res.status(200).json({
        isLive: true,
        broadcast: responseBroadcast,
      })
    }

    // Fallback if broadcaster started < 20s ago before LiveKit room showed up
    if (activeBroadcast) {
      const startedAge = Date.now() - new Date(activeBroadcast.started_at).getTime()
      if (startedAge < 20000) {
        return res.status(200).json({
          isLive: true,
          broadcast: activeBroadcast,
        })
      }
      activeBroadcast = null
    }

    return res.status(200).json({
      isLive: false,
      broadcast: null,
    })
  } catch (err) {
    console.error('Error querying LiveKit rooms in broadcast api:', err)
    return res.status(200).json({
      isLive: Boolean(activeBroadcast),
      broadcast: activeBroadcast,
    })
  }
}
