import React, { useState, useEffect } from 'react'
import { useElectron } from '../hooks/useElectron'
import type { PlayerProfile, LauncherSettings, ProgressEvent, PackManifest, LaunchBehavior } from '../../../shared/types'
import { NICK_VALIDATION, RAM_DEFAULTS } from '../../../shared/constants'
import { TitleBar } from '../components/TitleBar'
import { ProgressBar } from '../components/ProgressBar'
import { PlayerAvatar } from '../components/PlayerAvatar'

interface Props {
  profile: PlayerProfile
  settings: LauncherSettings
  onBack: () => void
  onSaved: () => void
  onProfileUpdated: (profile: PlayerProfile) => void
}

export function SettingsScreen({ profile, settings, onBack, onSaved, onProfileUpdated }: Props) {
  const { invoke, on, IPC } = useElectron()

  const [ramMb, setRamMb] = useState(settings.ramMb ?? 2048)
  const [installDir, setInstallDir] = useState(settings.installDir ?? '')
  const [launchBehavior, setLaunchBehavior] = useState<LaunchBehavior>(settings.launchBehavior ?? 'minimize')
  const [nick, setNick] = useState(profile.nick)
  const [nickError, setNickError] = useState('')
  const [showUuidWarning, setShowUuidWarning] = useState(false)
  const [systemRam, setSystemRam] = useState(8192)
  const [recommendedRam, setRecommendedRam] = useState(2048)
  const [saving, setSaving] = useState(false)
  const [repairing, setRepairing] = useState(false)
  const [repairStatus, setRepairStatus] = useState('')
  const [repairProgress, setRepairProgress] = useState<ProgressEvent | null>(null)
  const [packInfo, setPackInfo] = useState<{
    installedVersion: string | null
    installedModsCount: number
    minecraft: string
    modloader: string
    modloaderVersion: string
  } | null>(null)
  const [checkingPack, setCheckingPack] = useState(false)
  const [updatingPack, setUpdatingPack] = useState(false)
  const [packStatusMsg, setPackStatusMsg] = useState('')
  const [packCheckResult, setPackCheckResult] = useState<{
    offline: boolean
    upToDate: boolean
    addedFiles: string[]
    removedFiles: string[]
    manifest: PackManifest | null
  } | null>(null)
  const [showDangerModal, setShowDangerModal] = useState(false)
  const [cleanupInfo, setCleanupInfo] = useState<{ paths: string[]; skippedUnsafe: string[]; totalBytes: number } | null>(null)
  const [loadingCleanupInfo, setLoadingCleanupInfo] = useState(false)
  const [confirmDeleteText, setConfirmDeleteText] = useState('')
  const [deletingData, setDeletingData] = useState(false)
  const [deleteError, setDeleteError] = useState('')

  useEffect(() => {
    async function loadSystemInfo() {
      const ramInfo = await invoke<{ totalMb: number; recommendedMb: number }>(IPC.SETTINGS_GET_SYSTEM_RAM)
      setSystemRam(ramInfo.totalMb)
      setRecommendedRam(ramInfo.recommendedMb)
      const info = await invoke<{
        installedVersion: string | null
        installedModsCount: number
        minecraft: string
        modloader: string
        modloaderVersion: string
      }>(IPC.PACK_GET_INFO)
      setPackInfo(info)
    }
    loadSystemInfo()

    const cleanup = on(IPC.PACK_UPDATE_PROGRESS, (event) => {
      setRepairProgress(event as ProgressEvent)
    })
    return () => cleanup()
  }, [invoke, on, IPC])

  const maxRam = Math.max(
    RAM_DEFAULTS.MIN,
    Math.floor((systemRam * 0.75) / RAM_DEFAULTS.STEP) * RAM_DEFAULTS.STEP
  )
  const halfSystemRam = Math.floor(systemRam * RAM_DEFAULTS.RECOMMENDED_FRACTION)
  const markerStep = maxRam - RAM_DEFAULTS.MIN > 8192 ? 1024 : RAM_DEFAULTS.STEP
  const markerValues: number[] = []
  for (let v = RAM_DEFAULTS.MIN; v <= maxRam; v += markerStep) {
    markerValues.push(v)
  }
  if (!markerValues.includes(recommendedRam) && recommendedRam >= RAM_DEFAULTS.MIN && recommendedRam <= maxRam) {
    markerValues.push(recommendedRam)
  }

  function validateNick(value: string): string {
    const trimmed = value.trim()
    if (trimmed.length < NICK_VALIDATION.MIN_LENGTH) return `Mínimo ${NICK_VALIDATION.MIN_LENGTH} caracteres`
    if (trimmed.length > NICK_VALIDATION.MAX_LENGTH) return `Máximo ${NICK_VALIDATION.MAX_LENGTH} caracteres`
    if (!NICK_VALIDATION.PATTERN.test(trimmed)) return NICK_VALIDATION.PATTERN_MESSAGE
    return ''
  }

  async function handleChooseFolder() {
    const chosen = await invoke<string | null>(IPC.SETTINGS_CHOOSE_FOLDER)
    if (chosen) setInstallDir(chosen)
  }

  function handleNickChange(e: React.ChangeEvent<HTMLInputElement>) {
    const value = e.target.value
    setNick(value)
    if (nickError) setNickError(validateNick(value))
  }

  function handleSaveNick() {
    const err = validateNick(nick)
    if (err) { setNickError(err); return }
    if (nick.trim() !== profile.nick) {
      setShowUuidWarning(true)
    }
  }

  async function confirmNickChange() {
    setSaving(true)
    try {
      const updated = await invoke<PlayerProfile>(IPC.PROFILE_SAVE, nick.trim())
      onProfileUpdated(updated)
      setShowUuidWarning(false)
    } catch (err) {
      setNickError((err as Error).message)
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveSettings() {
    setSaving(true)
    try {
      await invoke(IPC.SETTINGS_SET, { ramMb, installDir, launchBehavior })
      onSaved()
    } catch (err) {
      console.error('Erro ao salvar:', err)
    } finally {
      setSaving(false)
    }
  }

  async function handleRepair() {
    setRepairing(true)
    setRepairStatus('Verificando arquivos...')
    setRepairProgress(null)
    try {
      const result = await invoke<{ success: boolean; downloaded?: number; deleted?: number }>(IPC.PACK_REPAIR)
      const downloaded = result?.downloaded ?? 0
      const deleted = result?.deleted ?? 0
      if (downloaded === 0 && deleted === 0) {
        setRepairStatus('✓ Instalação íntegra! Nenhum arquivo corrompido encontrado.')
      } else {
        setRepairStatus(`✓ Reparação concluída! (${downloaded} baixado(s), ${deleted} removido(s))`)
      }
      const refreshedInfo = await invoke<{
        installedVersion: string | null
        installedModsCount: number
        minecraft: string
        modloader: string
        modloaderVersion: string
      }>(IPC.PACK_GET_INFO)
      setPackInfo(refreshedInfo)
    } catch (err) {
      setRepairStatus(`✗ Erro: ${(err as Error).message}`)
    } finally {
      setRepairing(false)
      setRepairProgress(null)
    }
  }

  async function handleOpenGameFolder(subfolder?: string) {
    await invoke(IPC.SETTINGS_OPEN_GAME_FOLDER, subfolder)
  }

  async function handleCheckPackUpdates() {
    setCheckingPack(true)
    setPackStatusMsg('')
    setPackCheckResult(null)
    try {
      const result = await invoke<{
        offline: boolean
        installedVersion: string | null
        installedModsCount: number
        upToDate: boolean
        addedFiles: string[]
        removedFiles: string[]
        manifest: PackManifest | null
      }>(IPC.PACK_CHECK_STATUS)

      setPackInfo((prev) =>
        prev
          ? {
              ...prev,
              installedVersion: result.installedVersion,
              installedModsCount: result.installedModsCount
            }
          : prev
      )
      setPackCheckResult(result)

      if (result.offline) {
        setPackStatusMsg('⚠ Sem conexão para verificar atualizações.')
      } else if (result.upToDate && result.manifest) {
        setPackStatusMsg('✓ Modpack atualizado!')
      }
    } catch (err) {
      setPackStatusMsg(`✗ Erro ao verificar: ${(err as Error).message}`)
    } finally {
      setCheckingPack(false)
    }
  }

  async function handleApplyPackUpdate() {
    if (!packCheckResult?.manifest) return
    setUpdatingPack(true)
    setPackStatusMsg('')
    setRepairProgress(null)
    try {
      const res = await invoke<{
        success: boolean
        installedVersion: string
        installedModsCount: number
      }>(IPC.PACK_APPLY_UPDATE, packCheckResult.manifest)

      setPackInfo((prev) =>
        prev
          ? {
              ...prev,
              installedVersion: res.installedVersion,
              installedModsCount: res.installedModsCount
            }
          : prev
      )
      setPackCheckResult({
        offline: false,
        upToDate: true,
        addedFiles: [],
        removedFiles: [],
        manifest: packCheckResult.manifest
      })
      setPackStatusMsg('✓ Modpack atualizado!')
    } catch (err) {
      setPackStatusMsg(`✗ Erro ao atualizar: ${(err as Error).message}`)
    } finally {
      setUpdatingPack(false)
      setRepairProgress(null)
    }
  }

  function formatBytes(bytes: number): string {
    if (bytes <= 0) return '0 MB'
    const units = ['B', 'KB', 'MB', 'GB']
    let value = bytes
    let idx = 0
    while (value >= 1024 && idx < units.length - 1) {
      value /= 1024
      idx++
    }
    return `${value.toFixed(idx >= 2 ? 2 : 0)} ${units[idx]}`
  }

  async function handleOpenDangerModal() {
    setShowDangerModal(true)
    setConfirmDeleteText('')
    setDeleteError('')
    setCleanupInfo(null)
    setLoadingCleanupInfo(true)
    try {
      const info = await invoke<{ paths: string[]; skippedUnsafe: string[]; totalBytes: number }>(
        IPC.SETTINGS_GET_CLEANUP_INFO
      )
      setCleanupInfo(info)
    } catch (err) {
      setDeleteError(`Erro ao verificar pastas: ${(err as Error).message}`)
    } finally {
      setLoadingCleanupInfo(false)
    }
  }

  async function handleConfirmDeleteAll() {
    if (confirmDeleteText.trim().toUpperCase() !== 'APAGAR') return
    setDeletingData(true)
    setDeleteError('')
    try {
      await invoke(IPC.SETTINGS_UNINSTALL_DATA)
    } catch (err) {
      setDeleteError((err as Error).message)
      setDeletingData(false)
    }
  }

  return (
    <div style={styles.container} className="screen-enter">
      <TitleBar onOpenSettings={() => {}} showSettingsButton={false} />

      <div style={styles.header}>
        <button className="mc-button" onClick={onBack} style={{ fontSize: 12 }}>
          ← Voltar
        </button>
        <h2 style={styles.title}>⚙ CONFIGURAÇÕES</h2>
        <div style={{ width: 80 }} />
      </div>

      <div style={styles.content}>
        {/* ── Memória ──────────────────────────────────────── */}
        <section className="mc-panel" style={styles.section}>
          <h3 style={styles.sectionTitle}>MEMÓRIA RAM</h3>

          <div style={styles.ramDisplay}>
            <span style={styles.ramValue}>{(ramMb / 1024).toFixed(1)} GB</span>
            {ramMb === recommendedRam && (
              <span style={styles.recommendedBadge}>★ Recomendado</span>
            )}
          </div>

          <input
            type="range"
            min={RAM_DEFAULTS.MIN}
            max={maxRam}
            step={RAM_DEFAULTS.STEP}
            value={ramMb}
            onChange={(e) => setRamMb(Number(e.target.value))}
            style={styles.slider}
          />

          <div style={styles.ramRange}>
            <span>{(RAM_DEFAULTS.MIN / 1024).toFixed(1)} GB</span>
            <span>{(maxRam / 1024).toFixed(1)} GB disponível</span>
          </div>

          <p style={styles.hint}>
            Recomendado: {(recommendedRam / 1024).toFixed(1)} GB{' '}
            {halfSystemRam > RAM_DEFAULTS.MAX_CAP
              ? `(ideal para o modpack — sua RAM total: ${(systemRam / 1024).toFixed(0)} GB)`
              : halfSystemRam < RAM_DEFAULTS.MIN
                ? `(mínimo recomendado — sua RAM total: ${(systemRam / 1024).toFixed(0)} GB)`
                : `(metade da sua RAM de ${(systemRam / 1024).toFixed(0)} GB)`}
          </p>

          {/* Marcadores visuais */}
          {maxRam > RAM_DEFAULTS.MIN && (
            <div style={styles.ramMarkers}>
              {markerValues.map((val) => {
                const pct = ((val - RAM_DEFAULTS.MIN) / (maxRam - RAM_DEFAULTS.MIN)) * 100
                return (
                  <div
                    key={val}
                    style={{
                      position: 'absolute',
                      left: `${pct}%`,
                      transform: 'translateX(-50%)',
                      width: 2,
                      height: val === recommendedRam ? 8 : 4,
                      background: val === recommendedRam ? 'var(--color-gold)' : '#555',
                      top: 0
                    }}
                  />
                )
              })}
            </div>
          )}
        </section>

        {/* ── Comportamento ao jogar ───────────────────────── */}
        <section className="mc-panel" style={styles.section}>
          <h3 style={styles.sectionTitle}>COMPORTAMENTO AO JOGAR</h3>

          <div style={styles.behaviorRow}>
            {(
              [
                { value: 'minimize', label: 'Minimizar' },
                { value: 'keep', label: 'Manter aberto' },
                { value: 'close', label: 'Fechar launcher' }
              ] as const
            ).map((opt) => {
              const active = launchBehavior === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  className="mc-button"
                  onClick={() => setLaunchBehavior(opt.value)}
                  style={{
                    ...styles.behaviorBtn,
                    ...(active ? styles.behaviorBtnActive : {})
                  }}
                >
                  {active ? `✓ ${opt.label}` : opt.label}
                </button>
              )
            })}
          </div>

          <p style={styles.hint}>
            {launchBehavior === 'minimize' &&
              'Minimiza o launcher enquanto o Minecraft estiver aberto e restaura quando você fechar o jogo.'}
            {launchBehavior === 'keep' &&
              'Mantém o launcher aberto normalmente enquanto o Minecraft estiver rodando.'}
            {launchBehavior === 'close' &&
              'Fecha o launcher automaticamente assim que o Minecraft abrir (libera ~150–300 MB de RAM).'}
          </p>
        </section>

        {/* ── Pasta de instalação ───────────────────────────── */}
        <section className="mc-panel" style={styles.section}>
          <h3 style={styles.sectionTitle}>PASTA DE INSTALAÇÃO</h3>

          <div style={styles.folderRow}>
            <input
              className="mc-input"
              value={installDir}
              onChange={(e) => setInstallDir(e.target.value)}
              style={{ flex: 1 }}
              readOnly
            />
            <button className="mc-button" onClick={handleChooseFolder} style={{ flexShrink: 0 }}>
              Procurar
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button className="mc-button" onClick={() => handleOpenGameFolder()} style={styles.utilBtn}>
              📂 Abrir pasta
            </button>
            <button
              className="mc-button"
              onClick={handleRepair}
              disabled={repairing || updatingPack}
              style={styles.utilBtn}
            >
              {repairing ? '⏳ Reparando...' : '🔧 Reparar instalação'}
            </button>
          </div>

          {/* Atalhos rápidos de subpastas */}
          <div style={styles.shortcutsWrapper}>
            <span style={styles.label}>ATALHOS RÁPIDOS</span>
            <div style={styles.shortcutsGrid}>
              {[
                { folder: 'mods', label: '🧩 Mods' },
                { folder: 'shaderpacks', label: '✨ Shaders' },
                { folder: 'resourcepacks', label: '🎨 Texturas' },
                { folder: 'screenshots', label: '📸 Screenshots' },
                { folder: 'saves', label: '💾 Saves' },
                { folder: 'launcher-logs', label: '📄 Logs' }
              ].map((item) => (
                <button
                  key={item.folder}
                  className="mc-button"
                  onClick={() => handleOpenGameFolder(item.folder)}
                  style={styles.shortcutBtn}
                  title={`Abrir pasta ${item.folder}/`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {repairing && repairProgress && (
            <div style={{ marginTop: 8 }}>
              <ProgressBar progress={repairProgress} />
            </div>
          )}

          {repairStatus && !repairProgress && (
            <p style={{ fontSize: 12, marginTop: 8, color: repairStatus.startsWith('✓') ? 'var(--color-grass)' : repairStatus.startsWith('✗') ? 'var(--color-red)' : 'var(--color-text-dim)' }}>
              {repairStatus}
            </p>
          )}
        </section>

        {/* ── Modpack ───────────────────────────────────────── */}
        <section className="mc-panel" style={styles.section}>
          <h3 style={styles.sectionTitle}>MODPACK</h3>

          <div style={styles.packTagsRow}>
            <span
              style={{
                ...styles.packTag,
                color: packInfo?.installedVersion || (packInfo?.installedModsCount ?? 0) > 0
                  ? 'var(--color-grass)'
                  : 'var(--color-amber)',
                borderColor: packInfo?.installedVersion || (packInfo?.installedModsCount ?? 0) > 0
                  ? '#3d5c28'
                  : '#6a4800'
              }}
            >
              {packInfo?.installedVersion || (packInfo?.installedModsCount ?? 0) > 0
                ? '✓ Instalado'
                : 'Não instalado'}
            </span>
            <span style={styles.packTag}>
              MC {packInfo?.minecraft ?? '1.20.1'}
            </span>
            <span style={styles.packTag}>
              Forge {packInfo?.modloaderVersion ?? '?'}
            </span>
            <span style={styles.packTag}>
              {packInfo ? `${packInfo.installedModsCount} mods` : '...'}
            </span>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
            <button
              className="mc-button"
              onClick={handleCheckPackUpdates}
              disabled={checkingPack || updatingPack || repairing}
              style={styles.utilBtn}
            >
              {checkingPack ? '⏳ Verificando...' : '🔄 Verificar atualizações'}
            </button>

            {packCheckResult && !packCheckResult.offline && !packCheckResult.upToDate && packCheckResult.manifest && (
              <button
                className="mc-button mc-button--primary"
                onClick={handleApplyPackUpdate}
                disabled={updatingPack || repairing}
                style={styles.packUpdateBtn}
              >
                {updatingPack ? '⏳ Atualizando...' : '⬇ Baixar atualização'}
              </button>
            )}
          </div>

          {updatingPack && repairProgress && (
            <div style={{ marginTop: 8 }}>
              <ProgressBar progress={repairProgress} />
            </div>
          )}

          {packStatusMsg && !updatingPack && (
            <p
              style={{
                fontSize: 12,
                marginTop: 4,
                color: packStatusMsg.startsWith('✓')
                  ? 'var(--color-grass)'
                  : packStatusMsg.startsWith('⚠')
                    ? 'var(--color-amber)'
                    : 'var(--color-red)'
              }}
            >
              {packStatusMsg}
            </p>
          )}

          {packCheckResult && !packCheckResult.offline && !packCheckResult.upToDate && packCheckResult.manifest && !updatingPack && (
            <div style={styles.packDiffBox}>
              <p style={{ fontSize: 11, color: 'var(--color-amber)', marginBottom: 6 }}>
                Alterações disponíveis no modpack
              </p>

              {packCheckResult.manifest.changelog && (
                <div style={{ marginBottom: 6 }}>
                  {packCheckResult.manifest.changelog.split('\n').map((line, i) => (
                    <p key={i} style={{ fontSize: 11, color: '#bbb', margin: '1px 0' }}>
                      {line}
                    </p>
                  ))}
                </div>
              )}

              {packCheckResult.addedFiles.map((file) => (
                <p key={`add-${file}`} style={{ fontSize: 10, color: 'var(--color-grass)', fontFamily: 'Consolas, monospace', margin: '1px 0' }}>
                  + {file}
                </p>
              ))}
              {packCheckResult.removedFiles.map((file) => (
                <p key={`rem-${file}`} style={{ fontSize: 10, color: 'var(--color-red)', fontFamily: 'Consolas, monospace', margin: '1px 0' }}>
                  - {file}
                </p>
              ))}
            </div>
          )}
        </section>

        {/* ── Perfil ────────────────────────────────────────── */}
        <section className="mc-panel" style={styles.section}>
          <h3 style={styles.sectionTitle}>PERFIL</h3>

          <label style={styles.label}>NICKNAME</label>
          <div style={styles.folderRow}>
            <PlayerAvatar nick={nick.trim() || profile.nick} size={32} borderColor="#333" />
            <input
              className="mc-input"
              value={nick}
              onChange={handleNickChange}
              maxLength={NICK_VALIDATION.MAX_LENGTH}
              style={{ flex: 1, ...(nickError ? { borderColor: 'var(--color-red)' } : {}) }}
            />
            <button
              className="mc-button"
              onClick={handleSaveNick}
              disabled={saving || nick.trim() === profile.nick}
              style={{ flexShrink: 0 }}
            >
              Salvar
            </button>
          </div>
          {nickError && <p style={{ color: 'var(--color-red)', fontSize: 12, marginTop: 4 }}>⚠ {nickError}</p>}

          {/* Dica de Skin via SkinRestorer */}
          <div style={{ marginTop: 8, padding: '8px 10px', background: '#181818', border: '1px solid #2a2a2a', fontSize: 11, color: '#888', lineHeight: 1.5 }}>
            💡 <strong style={{ color: '#bbb' }}>Como trocar de Skin no servidor:</strong>{' '}
            Dentro do jogo, use o comando{' '}
            <code style={{ color: 'var(--color-gold)', background: '#111', padding: '1px 5px' }}>/skin set mojang &lt;nick_original&gt;</code>{' '}
            ou{' '}
            <code style={{ color: 'var(--color-gold)', background: '#111', padding: '1px 5px' }}>/skin set web classic &quot;url_da_skin.png&quot;</code>
          </div>
        </section>

        {/* ── Zona de Perigo ────────────────────────────────── */}
        <section className="mc-panel" style={{ ...styles.section, ...styles.dangerSection }}>
          <h3 style={{ ...styles.sectionTitle, color: 'var(--color-red)' }}>⚠ ZONA DE PERIGO</h3>
          <p style={styles.dangerDesc}>
            Apaga todos os arquivos criados pelo launcher (Minecraft, mods, Java, saves, logs,
            configurações e pastas no AppData). Útil quando você parar de jogar e quiser limpar o PC.
          </p>
          <p style={styles.hint}>
            Depois que o launcher fechar, basta apagar o arquivo executável (.exe) se quiser remover tudo.
          </p>
          <div style={{ marginTop: 4 }}>
            <button
              className="mc-button mc-button--danger"
              onClick={handleOpenDangerModal}
              disabled={repairing || updatingPack || saving || deletingData}
              style={styles.utilBtn}
            >
              🗑 Apagar todos os arquivos
            </button>
          </div>
        </section>

        {/* ── Sobre ─────────────────────────────────────────── */}
        <section className="mc-panel" style={{ ...styles.section, fontSize: 11, color: '#666' }}>
          <strong style={{ color: '#888' }}>BigornaCraft Launcher</strong> •
          Minecraft 1.20.1 Forge •{' '}
          <span style={{ color: '#444' }}>UUID: {profile.uuid}</span>
        </section>
      </div>

      {/* Salvar */}
      <div style={styles.saveBar}>
        <button className="mc-button" onClick={onBack}>
          Cancelar
        </button>
        <button
          className="mc-button mc-button--primary"
          onClick={handleSaveSettings}
          disabled={saving}
          style={{ minWidth: 160 }}
        >
          {saving ? 'Salvando...' : '✓ Salvar configurações'}
        </button>
      </div>

      {/* Modal de confirmação da Zona de Perigo */}
      {showDangerModal && (
        <div style={styles.overlay}>
          <div className="mc-panel" style={{ ...styles.warningModal, width: 460, borderColor: '#662222' }}>
            <h3 style={{ color: 'var(--color-red)', marginBottom: 10 }}>⚠ Apagar todos os arquivos?</h3>
            <p style={{ fontSize: 12, lineHeight: 1.6, color: '#ddd' }}>
              Esta ação é <strong style={{ color: 'var(--color-red)' }}>permanente</strong> e vai remover
              todos os dados do launcher, incluindo Minecraft, Forge, mods, Java, mundos/saves e
              configurações. O launcher será fechado automaticamente ao finalizar.
            </p>

            <div style={styles.cleanupBox}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 10, color: '#777', letterSpacing: 1 }}>PASTAS QUE SERÃO REMOVIDAS</span>
                {cleanupInfo && (
                  <span style={{ fontSize: 10, color: 'var(--color-amber)' }}>
                    ~{formatBytes(cleanupInfo.totalBytes)}
                  </span>
                )}
              </div>

              {loadingCleanupInfo ? (
                <p style={{ fontSize: 11, color: '#888' }}>Calculando pastas e tamanho...</p>
              ) : cleanupInfo && cleanupInfo.paths.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {cleanupInfo.paths.map((p) => (
                    <code key={p} style={styles.cleanupPath}>{p}</code>
                  ))}
                </div>
              ) : (
                <p style={{ fontSize: 11, color: '#888' }}>Nenhuma pasta encontrada para remover.</p>
              )}

              {cleanupInfo && cleanupInfo.skippedUnsafe.length > 0 && (
                <p style={{ fontSize: 10, color: 'var(--color-amber)', marginTop: 8, lineHeight: 1.4 }}>
                  ⚠ Pasta ignorada por segurança (diretório do sistema/usuário):{' '}
                  {cleanupInfo.skippedUnsafe.join(', ')}
                </p>
              )}
            </div>

            <div style={{ marginTop: 12 }}>
              <label style={{ ...styles.label, display: 'block', marginBottom: 6 }}>
                DIGITE <strong style={{ color: 'var(--color-red)' }}>APAGAR</strong> PARA CONFIRMAR
              </label>
              <input
                className="mc-input"
                value={confirmDeleteText}
                onChange={(e) => setConfirmDeleteText(e.target.value)}
                placeholder="APAGAR"
                disabled={deletingData}
                autoFocus
                style={{ fontSize: 12 }}
              />
            </div>

            {deleteError && (
              <p style={{ color: 'var(--color-red)', fontSize: 11, marginTop: 8 }}>
                ⚠ {deleteError}
              </p>
            )}

            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <button
                className="mc-button"
                onClick={() => setShowDangerModal(false)}
                disabled={deletingData}
                style={{ flex: 1, fontSize: 12 }}
              >
                Cancelar
              </button>
              <button
                className="mc-button mc-button--danger"
                onClick={handleConfirmDeleteAll}
                disabled={
                  deletingData ||
                  loadingCleanupInfo ||
                  confirmDeleteText.trim().toUpperCase() !== 'APAGAR'
                }
                style={{ flex: 1, fontSize: 12 }}
              >
                {deletingData ? '⏳ Apagando...' : '🗑 Apagar tudo e fechar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de aviso de UUID */}
      {showUuidWarning && (
        <div style={styles.overlay}>
          <div className="mc-panel" style={styles.warningModal}>
            <h3 style={{ color: 'var(--color-amber)', marginBottom: 12 }}>⚠ Atenção!</h3>
            <p style={{ fontSize: 13, lineHeight: 1.6 }}>
              Trocar o nickname de <strong>{profile.nick}</strong> para{' '}
              <strong>{nick.trim()}</strong> irá{' '}
              <strong style={{ color: 'var(--color-red)' }}>alterar seu UUID</strong>.
            </p>
            <p style={{ fontSize: 13, lineHeight: 1.6, marginTop: 8, color: '#aaa' }}>
              Isso pode fazer você <strong>perder o inventário e progresso</strong> no servidor,
              pois o servidor identifica jogadores pelo UUID.
            </p>
            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <button
                className="mc-button"
                onClick={() => setShowUuidWarning(false)}
                style={{ flex: 1 }}
              >
                Cancelar
              </button>
              <button
                className="mc-button mc-button--danger"
                onClick={confirmNickChange}
                disabled={saving}
                style={{ flex: 1 }}
              >
                Confirmar troca
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    width: '100vw',
    height: '100vh',
    display: 'flex',
    flexDirection: 'column',
    background: 'var(--color-bg)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '12px 16px',
    borderBottom: '1px solid #333',
    flexShrink: 0,
  },
  title: {
    fontSize: 14,
    color: '#aaa',
    letterSpacing: 2,
  },
  content: {
    flex: 1,
    overflowY: 'auto',
    padding: '16px',
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  sectionTitle: {
    fontSize: 11,
    letterSpacing: 2,
    color: '#888',
    marginBottom: 4,
  },
  ramDisplay: {
    display: 'flex',
    alignItems: 'center',
    gap: 12,
  },
  ramValue: {
    fontSize: 24,
    color: 'var(--color-grass)',
    fontFamily: 'var(--font-minecraft)',
  },
  recommendedBadge: {
    background: '#2a3d1a',
    color: 'var(--color-gold)',
    fontSize: 10,
    padding: '2px 8px',
    border: '1px solid #3d5c28',
  },
  slider: {
    width: '100%',
    accentColor: 'var(--color-grass)',
    cursor: 'pointer',
  },
  ramRange: {
    display: 'flex',
    justifyContent: 'space-between',
    fontSize: 10,
    color: '#555',
  },
  ramMarkers: {
    position: 'relative',
    height: 8,
    width: '100%',
  },
  hint: {
    fontSize: 11,
    color: '#555',
  },
  behaviorRow: {
    display: 'flex',
    gap: 8,
    flexWrap: 'wrap',
  },
  behaviorBtn: {
    flex: '1 1 120px',
    fontSize: 11,
    padding: '7px 10px',
  },
  behaviorBtnActive: {
    backgroundColor: 'var(--color-grass-dark)',
    color: '#fff',
    outline: '1px solid var(--color-grass)',
  },
  folderRow: {
    display: 'flex',
    gap: 8,
    alignItems: 'center',
  },
  utilBtn: {
    fontSize: 11,
    padding: '6px 12px',
  },
  shortcutsWrapper: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    marginTop: 8,
    paddingTop: 8,
    borderTop: '1px solid #3a3a3a',
  },
  shortcutsGrid: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 6,
  },
  shortcutBtn: {
    fontSize: 11,
    padding: '5px 10px',
  },
  packTagsRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 6,
  },
  packTag: {
    background: '#1c1c1c',
    color: '#bbb',
    fontSize: 11,
    padding: '3px 8px',
    border: '1px solid #3d3d3d',
  },
  packUpdateBtn: {
    fontSize: 11,
    padding: '6px 14px',
    letterSpacing: 0.5,
  },
  packDiffBox: {
    marginTop: 6,
    padding: 10,
    background: '#111',
    border: '1px solid #333',
    maxHeight: 150,
    overflowY: 'auto',
  },
  label: {
    fontSize: 10,
    letterSpacing: 1,
    color: '#888',
  },
  saveBar: {
    display: 'flex',
    gap: 8,
    padding: '12px 16px',
    borderTop: '1px solid #333',
    justifyContent: 'flex-end',
    flexShrink: 0,
  },
  overlay: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(0,0,0,0.7)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 100,
  },
  warningModal: {
    width: 400,
    maxWidth: '90%',
  },
  dangerSection: {
    background: '#261818',
    borderColor: '#5c2020',
    boxShadow: '2px 2px 0 #441818, inset 1px 1px 0 rgba(255,80,80,0.06)',
  },
  dangerDesc: {
    fontSize: 11,
    color: '#bbb',
    lineHeight: 1.5,
  },
  cleanupBox: {
    marginTop: 10,
    padding: 10,
    background: '#111',
    border: '1px solid #333',
    maxHeight: 140,
    overflowY: 'auto',
  },
  cleanupPath: {
    fontSize: 10,
    color: '#ccc',
    fontFamily: 'Consolas, monospace',
    wordBreak: 'break-all',
  },
}
