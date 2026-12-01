import React, { useState, useEffect, useRef } from 'react'
import { supabase } from '../../lib/supabase'
import { useRadio } from '../../context/RadioContext'
import { useAuth } from '../../context/AuthContext'
import {
  getLocalRecordings,
  saveLocalRecording,
  togglePublishLocalRecording,
  deleteLocalRecording,
  detectAudioDuration,
  type RecordingWithChannel,
} from '../../lib/localRecordings'
import { Card } from '../../components/ui/Card'
import { Button } from '../../components/ui/Button'
import { Input } from '../../components/ui/Input'
import { Select } from '../../components/ui/Select'
import { Textarea } from '../../components/ui/Textarea'
import { Modal } from '../../components/ui/Modal'
import { Spinner } from '../../components/ui/Spinner'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import {
  Disc,
  Play,
  Pause,
  Download,
  Trash2,
  CheckCircle,
  ShieldCheck,
  Clock,
  Upload,
  Link as LinkIcon,
  FileAudio,
} from 'lucide-react'
import { formatDate, formatDuration, formatFileSize } from '../../utils/formatters'

export const RecordingsPage: React.FC = () => {
  const { channels } = useRadio()
  const { profile } = useAuth()

  const [recordings, setRecordings] = useState<RecordingWithChannel[]>([])
  const [loading, setLoading] = useState(true)
  const [activeAudio, setActiveAudio] = useState<{ id: string; audio: HTMLAudioElement } | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [deletingRec, setDeletingRec] = useState<RecordingWithChannel | null>(null)

  // Upload modal state
  const [isUploadOpen, setIsUploadOpen] = useState(false)
  const [uploadMode, setUploadMode] = useState<'file' | 'url'>('file')
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [externalUrl, setExternalUrl] = useState('')
  const [uploadTitle, setUploadTitle] = useState('')
  const [uploadChannelId, setUploadChannelId] = useState('')
  const [uploadDescription, setUploadDescription] = useState('')
  const [detectedDuration, setDetectedDuration] = useState(0)
  const [publishNow, setPublishNow] = useState(false)
  const [isUploading, setIsUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (channels.length > 0 && !uploadChannelId) {
      setUploadChannelId(channels[0].id)
    }
  }, [channels, uploadChannelId])

  const loadRecordings = async () => {
    try {
      setLoading(true)
      const localRecs = await getLocalRecordings(false)
      let remoteRecs: RecordingWithChannel[] = []

      try {
        const { data, error } = await supabase
          .from('recordings')
          .select('*, channel:channels(*)')
          .order('recorded_at', { ascending: false })
        if (!error && data) {
          remoteRecs = data
        }
      } catch {}

      const merged = [...localRecs, ...remoteRecs].sort(
        (a, b) => new Date(b.recorded_at || 0).getTime() - new Date(a.recorded_at || 0).getTime()
      )
      setRecordings(merged)
    } catch (err) {
      console.error('Error loading recordings:', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadRecordings()
    return () => {
      if (activeAudio) {
        activeAudio.audio.pause()
      }
    }
  }, [])

  const resetUploadForm = () => {
    setUploadMode('file')
    setSelectedFile(null)
    setExternalUrl('')
    setUploadTitle('')
    setUploadDescription('')
    setDetectedDuration(0)
    setPublishNow(false)
    setUploadError(null)
    if (channels.length > 0) setUploadChannelId(channels[0].id)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleFileChange = async (file: File | null) => {
    setUploadError(null)
    setSelectedFile(file)
    if (!file) {
      setDetectedDuration(0)
      return
    }
    if (!uploadTitle.trim()) {
      const baseName = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ')
      setUploadTitle(baseName)
    }
    const dur = await detectAudioDuration(file)
    setDetectedDuration(dur)
  }

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setUploadError(null)

    if (!uploadTitle.trim()) {
      setUploadError('Ingresá un título para la grabación')
      return
    }

    if (uploadMode === 'file' && !selectedFile) {
      setUploadError('Seleccioná un archivo de audio (MP3, WAV, OGG, M4A o WebM)')
      return
    }

    if (uploadMode === 'url') {
      const trimmedUrl = externalUrl.trim()
      if (!trimmedUrl || !/^https?:\/\//i.test(trimmedUrl)) {
        setUploadError('Ingresá una URL válida que comience con http:// o https://')
        return
      }
    }

    setIsUploading(true)
    try {
      let duration = detectedDuration
      if (uploadMode === 'url' && duration === 0) {
        duration = await detectAudioDuration(externalUrl.trim())
      }

      const savedLocal = await saveLocalRecording({
        broadcastId: null,
        channelId: uploadChannelId || channels[0]?.id || 'enigma-tv',
        title: uploadTitle.trim(),
        description: uploadDescription.trim() || null,
        durationSeconds: duration,
        blob: uploadMode === 'file' ? selectedFile : null,
        externalUrl: uploadMode === 'url' ? externalUrl.trim() : null,
        isPublished: publishNow,
      })

      // Best-effort sync to Supabase Storage / DB if connected and not demo user
      const isDemo = profile?.id?.startsWith('demo-')
      if (!isDemo) {
        try {
          let remoteUrl = uploadMode === 'url' ? externalUrl.trim() : null
          let filePath: string | null = null

          if (uploadMode === 'file' && selectedFile) {
            const ext = selectedFile.name.split('.').pop() || 'mp3'
            filePath = `${uploadChannelId || 'general'}/${savedLocal.id}.${ext}`
            const { error: upErr } = await supabase.storage
              .from('recordings')
              .upload(filePath, selectedFile, { contentType: selectedFile.type || 'audio/mpeg' })

            if (!upErr) {
              const { data: pubUrl } = supabase.storage.from('recordings').getPublicUrl(filePath)
              remoteUrl = pubUrl.publicUrl
            }
          }

          if (remoteUrl) {
            await supabase.from('recordings').insert({
              channel_id: uploadChannelId || null,
              title: uploadTitle.trim(),
              description: uploadDescription.trim() || null,
              file_path: filePath,
              file_url: remoteUrl,
              file_size_bytes: selectedFile ? selectedFile.size : null,
              duration_seconds: duration,
              format: savedLocal.format,
              status: publishNow ? 'published' : 'ready',
              is_published: publishNow,
              published_at: publishNow ? new Date().toISOString() : null,
            })
          }
        } catch {}
      }

      await loadRecordings()
      resetUploadForm()
      setIsUploadOpen(false)
    } catch (err) {
      console.error('Error uploading recording:', err)
      setUploadError('No se pudo guardar la grabación. Intentá nuevamente.')
    } finally {
      setIsUploading(false)
    }
  }

  const handleTogglePlay = (rec: RecordingWithChannel) => {
    if (activeAudio?.id === rec.id) {
      if (isPlaying) {
        activeAudio.audio.pause()
        setIsPlaying(false)
      } else {
        activeAudio.audio.play()
        setIsPlaying(true)
      }
      return
    }

    if (activeAudio) {
      activeAudio.audio.pause()
    }

    if (!rec.file_url) return

    const audio = new Audio(rec.file_url)
    audio.play()
    setActiveAudio({ id: rec.id, audio })
    setIsPlaying(true)

    audio.onended = () => {
      setIsPlaying(false)
      setActiveAudio(null)
    }
  }

  const handleTogglePublish = async (rec: RecordingWithChannel) => {
    try {
      const nextState = !rec.is_published
      if (rec.isLocal || rec.id.startsWith('local-rec-')) {
        await togglePublishLocalRecording(rec.id, nextState)
      } else {
        const { error } = await supabase
          .from('recordings')
          .update({
            is_published: nextState,
            status: nextState ? 'published' : 'ready',
            published_at: nextState ? new Date().toISOString() : null,
          })
          .eq('id', rec.id)
        if (error) throw error
      }
      setRecordings((prev) =>
        prev.map((r) =>
          r.id === rec.id
            ? { ...r, is_published: nextState, status: nextState ? 'published' : 'ready' }
            : r
        )
      )
    } catch (err) {
      console.error('Error toggling publication:', err)
    }
  }

  const handleDelete = async () => {
    if (!deletingRec) return
    try {
      if (deletingRec.isLocal || deletingRec.id.startsWith('local-rec-')) {
        await deleteLocalRecording(deletingRec.id)
      } else {
        const { error } = await supabase
          .from('recordings')
          .delete()
          .eq('id', deletingRec.id)
        if (error) throw error
      }
      await loadRecordings()
      setDeletingRec(null)
    } catch (err) {
      console.error('Error deleting recording:', err)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-white">
            Grabaciones y Archivo Sonoro
          </h1>
          <p className="text-xs text-slate-500">
            Revisión docente, subida de audios grabados, consentimiento institucional y publicación oficial.
          </p>
        </div>

        <Button
          variant="primary"
          icon={<Upload className="w-4 h-4" />}
          onClick={() => {
            resetUploadForm()
            setIsUploadOpen(true)
          }}
        >
          Subir Grabación
        </Button>
      </div>

      {/* Institutional Privacy Alert */}
      <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200/80 dark:border-amber-900/40 flex items-start gap-3 text-xs text-amber-800 dark:text-amber-300">
        <ShieldCheck className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        <div>
          <strong className="block font-bold">Protocolo de Privacidad y Voces de Menores</strong>
          <span>
            Las grabaciones de las transmisiones escolares se conservan de forma privada por defecto. Solamente los docentes autorizados pueden publicar un audio tras constatar la autorización parental o institucional correspondiente.
          </span>
        </div>
      </div>

      {loading ? (
        <div className="py-20 flex justify-center">
          <Spinner size="lg" text="Cargando fonoteca..." />
        </div>
      ) : recordings.length === 0 ? (
        <Card className="p-8 text-center text-slate-400 space-y-3">
          <Disc className="w-8 h-8 mx-auto opacity-50" />
          <div>
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
              No hay grabaciones archivadas en el sistema
            </p>
            <p className="text-xs text-slate-400 mt-1">
              Al finalizar una transmisión en vivo en el estudio se guardará aquí automáticamente, o podés subir un archivo de audio ya grabado.
            </p>
          </div>
          <div>
            <Button
              size="sm"
              variant="primary"
              icon={<Upload className="w-4 h-4" />}
              onClick={() => {
                resetUploadForm()
                setIsUploadOpen(true)
              }}
            >
              Subir Primera Grabación
            </Button>
          </div>
        </Card>
      ) : (
        <Card padding="none" className="overflow-x-auto shadow-sm">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-400 font-bold">
              <tr>
                <th className="px-5 py-3.5">Emisión</th>
                <th className="px-4 py-3.5">Canal</th>
                <th className="px-4 py-3.5">Duración y Peso</th>
                <th className="px-4 py-3.5">Estado de Publicación</th>
                <th className="px-5 py-3.5 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {recordings.map((rec) => {
                const isThisPlaying = activeAudio?.id === rec.id && isPlaying

                return (
                  <tr key={rec.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40">
                    <td className="px-5 py-3.5">
                      <strong className="block text-slate-900 dark:text-white font-bold">
                        {rec.title}
                      </strong>
                      <span className="text-[11px] text-slate-400">
                        {rec.recorded_at ? formatDate(rec.recorded_at) : 'Sin fecha'}
                      </span>
                    </td>

                    <td className="px-4 py-3.5">
                      <span
                        className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full text-white"
                        style={{ backgroundColor: rec.channel?.color || '#6366f1' }}
                      >
                        {rec.channel?.name || 'Canal'}
                      </span>
                    </td>

                    <td className="px-4 py-3.5">
                      <div className="space-y-0.5 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        <span className="flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5" />
                          {formatDuration(rec.duration_seconds || 0)}
                        </span>
                        {rec.file_size_bytes && (
                          <span className="text-slate-400">
                            {formatFileSize(rec.file_size_bytes)}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      <button
                        onClick={() => handleTogglePublish(rec)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-[11px] font-bold transition-all ${
                          rec.is_published
                            ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800'
                            : 'bg-amber-50 dark:bg-amber-950 text-amber-600 dark:text-amber-400 border border-amber-200 dark:border-amber-800'
                        }`}
                      >
                        <CheckCircle className="w-3.5 h-3.5" />
                        <span>{rec.is_published ? 'Publicada en Web' : 'Privada / Revisar'}</span>
                      </button>
                    </td>

                    <td className="px-5 py-3.5 text-right space-x-2">
                      <Button
                        size="sm"
                        variant={isThisPlaying ? 'danger' : 'secondary'}
                        onClick={() => handleTogglePlay(rec)}
                        icon={
                          isThisPlaying ? (
                            <Pause className="w-3.5 h-3.5" />
                          ) : (
                            <Play className="w-3.5 h-3.5" />
                          )
                        }
                        className="text-xs py-1 px-2.5"
                      >
                        {isThisPlaying ? 'Pausar' : 'Escuchar'}
                      </Button>

                      {rec.file_url && (
                        <a
                          href={rec.file_url}
                          download={`${rec.title}.${rec.format || 'webm'}`}
                          className="inline-flex items-center justify-center p-1.5 rounded-lg text-slate-600 dark:text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                          title="Descargar audio para archivo escolar"
                        >
                          <Download className="w-4 h-4" />
                        </a>
                      )}

                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setDeletingRec(rec)}
                        icon={<Trash2 className="w-3.5 h-3.5 text-rose-500" />}
                        className="text-xs py-1 px-2 text-rose-500 hover:bg-rose-50"
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </Card>
      )}

      {/* Upload Recording Modal */}
      <Modal
        isOpen={isUploadOpen}
        onClose={() => !isUploading && setIsUploadOpen(false)}
        title="Subir Grabación ya Realizada"
        size="md"
      >
        <form onSubmit={handleUploadSubmit} className="space-y-4">
          {/* Source Type Tabs */}
          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setUploadMode('file')}
              className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-bold transition-all ${
                uploadMode === 'file'
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
              }`}
            >
              <FileAudio className="w-4 h-4" />
              <span>Archivo de Audio</span>
            </button>
            <button
              type="button"
              onClick={() => setUploadMode('url')}
              className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-bold transition-all ${
                uploadMode === 'url'
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
              }`}
            >
              <LinkIcon className="w-4 h-4" />
              <span>Enlace / URL</span>
            </button>
          </div>

          {uploadMode === 'file' ? (
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                Archivo de Audio
              </label>
              <div
                onClick={() => fileInputRef.current?.click()}
                className="cursor-pointer rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-indigo-500 dark:hover:border-indigo-500 p-5 text-center transition-colors bg-slate-50/60 dark:bg-slate-900/50"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="audio/*,.mp3,.wav,.ogg,.webm,.m4a,.aac"
                  className="hidden"
                  onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
                />
                <Upload className="w-7 h-7 mx-auto mb-2 text-indigo-500" />
                {selectedFile ? (
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                      {selectedFile.name}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {formatFileSize(selectedFile.size)}
                      {detectedDuration > 0 ? ` • Duración: ${formatDuration(detectedDuration)}` : ''}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Hacé clic para seleccionar un audio desde tu dispositivo
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Formatos soportados: MP3, WAV, OGG, M4A, WebM
                    </p>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <Input
              label="Enlace directo al archivo de audio"
              placeholder="https://ejemplo.com/programa-grabado.mp3"
              value={externalUrl}
              onChange={(e) => setExternalUrl(e.target.value)}
              helperText="Pegá la URL pública directa de un archivo MP3, OGG o WAV."
            />
          )}

          <Input
            label="Título de la Emisión o Podcast"
            placeholder="Ej: Entrevista Feria de Ciencias 2026"
            value={uploadTitle}
            onChange={(e) => setUploadTitle(e.target.value)}
            required
          />

          <Select
            label="Canal Correspondiente"
            value={uploadChannelId}
            onChange={(e) => setUploadChannelId(e.target.value)}
            options={channels.map((ch) => ({
              value: ch.id,
              label: ch.name,
            }))}
          />

          <Textarea
            label="Descripción (opcional)"
            placeholder="Resumen del programa, participantes o temática..."
            value={uploadDescription}
            onChange={(e) => setUploadDescription(e.target.value)}
          />

          <label className="flex items-center gap-2.5 cursor-pointer text-xs text-slate-700 dark:text-slate-300 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800">
            <input
              type="checkbox"
              checked={publishNow}
              onChange={(e) => setPublishNow(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span>
              <strong>Publicar inmediatamente</strong> en la sección pública de Grabaciones
            </span>
          </label>

          {uploadError && (
            <p className="text-xs text-rose-500 font-semibold">{uploadError}</p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setIsUploadOpen(false)}
              disabled={isUploading}
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              variant="primary"
              isLoading={isUploading}
              icon={<Upload className="w-4 h-4" />}
            >
              Guardar Grabación
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete Dialog */}
      <ConfirmDialog
        isOpen={!!deletingRec}
        onClose={() => setDeletingRec(null)}
        onConfirm={handleDelete}
        title="¿Eliminar Grabación?"
        message={`Estás por eliminar el archivo "${deletingRec?.title}". Esta acción es irreversible.`}
        confirmText="Eliminar Definitivamente"
        variant="danger"
      />
    </div>
  )
}
