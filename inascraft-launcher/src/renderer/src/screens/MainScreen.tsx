import React, { useState, useEffect, useCallback, useRef } from 'react'
import { useElectron } from '../hooks/useElectron'
import type { PlayerProfile, LauncherSettings, ProgressEvent, PackManifest } from '../../../shared/types'
import { SERVER_CONFIG } from '../../../shared/constants'
import { ProgressBar } from '../components/ProgressBar'
import { ServerStatus } from '../components/ServerStatus'
import { ChangelogModal } from '../components/ChangelogModal'
import { CrashModal } from '../components/CrashModal'
import { UpdateBanner } from '../components/UpdateBanner'
import { TitleBar } from '../components/TitleBar'
import { PlayerAvatar } from '../components/PlayerAvatar'

// Importar imagem de fundo — coloque o arquivo em src/renderer/src/assets/background.png
let backgroundImage = ''
try {
  backgroundImage = new URL('../assets/background.png', import.meta.url).href
} catch {
  // Sem background, usa cor sólida
}

interface Props {
  profile: PlayerProfile
  settings: LauncherSettings
  onOpenSettings: () => void
}

type LaunchState =
  | 'idle'
  | 'checking'
  | 'update-available'
  | 'updating'
  | 'installing'
  | 'launching'
  | 'running'
  | 'error'

const SPLASH_TEXTS = [
  'Cuidado com os Creepers!',
  'Não cave direto para baixo!',
  'Durma à noite para evitar monstros.',
  'Construa uma cama o quanto antes!',
  'Cobblestone é seu melhor amigo.',
  'Nunca troque diamantes por maçãs.',
  'O Herobrine não é real. Ou é?',
  'Crafting table primeiro!',
  'Fogo é uma boa ferramenta e um péssimo vizinho.',
  'Bienvenidos, welkom, bienvenue!',
  'Porcos podem voar com selas e cogumelos!',
  'Explora, constrói, sobrevive!',
]

export function MainScreen({ profile, settings, onOpenSettings }: Props) {
  const { invoke, on, IPC } = useElectron()

  const [launchState, setLaunchState] = useState<LaunchState>('idle')
  const [stoppingGame, setStoppingGame] = useState(false)
  const [progress, setProgress] = useState<ProgressEvent | null>(null)
  const [statusMessage, setStatusMessage] = useState('')
  const [isOffline, setIsOffline] = useState(false)
  const [installedVersion, setInstalledVersion] = useState<string | undefined>(settings.installedVersion)
  const [pendingManifest, setPendingManifest] = useState<PackManifest | null>(null)
  const [updateDiff, setUpdateDiff] = useState<{ addedFiles: string[]; removedFiles: string[] }>({ addedFiles: [], removedFiles: [] })
  const [availablePackUpdate, setAvailablePackUpdate] = useState<{
    isFirstInstall: boolean
    addedCount: number
    removedCount: number
  } | null>(null)
  const [showChangelog, setShowChangelog] = useState(false)
  const [crashData, setCrashData] = useState<{ log: string; logPath: string } | null>(null)
  const [launcherUpdateInfo, setLauncherUpdateInfo] = useState<{ status: string; info?: { version: string } } | null>(null)
  const [autoConnect, setAutoConnect] = useState<boolean>(() => {
    return localStorage.getItem('inascraft:autoConnect') !== 'false'
  })
  const [splashText] = useState(() => SPLASH_TEXTS[Math.floor(Math.random() * SPLASH_TEXTS.length)])

  const toggleAutoConnect = () => {
    setAutoConnect((prev) => {
      const next = !prev
      localStorage.setItem('inascraft:autoConnect', String(next))
      return next
    })
  }

  // Resolver que fica pendente até o usuário confirmar ou pular o update
  const updateResolverRef = useRef<((action: 'apply' | 'skip') => void) | null>(null)

  // Verificação silenciosa de novos mods ao abrir a tela principal
  useEffect(() => {
    let cancelled = false

    async function checkPackSilently() {
      try {
        const result = await invoke<{
          offline: boolean
          installedVersion: string | null
          upToDate: boolean
          addedFiles: string[]
          removedFiles: string[]
          manifest: PackManifest | null
        }>(IPC.PACK_CHECK_STATUS)

        if (cancelled) return

        if (!result.offline && !result.upToDate && result.manifest) {
          setAvailablePackUpdate({
            isFirstInstall: !result.installedVersion,
            addedCount: result.addedFiles.length,
            removedCount: result.removedFiles.length
          })
        } else if (!result.offline && result.upToDate) {
          setAvailablePackUpdate(null)
        }
      } catch {
        // Silencioso: não interrompe o usuário caso falhe
      }
    }

    checkPackSilently()
    return () => { cancelled = true }
  }, [invoke, IPC])

  // Registrar listeners de eventos do processo principal
  useEffect(() => {
    const cleanups: Array<() => void> = []

    cleanups.push(on(IPC.INSTALL_PROGRESS, (event) => {
      setProgress(event as ProgressEvent)
    }))

    cleanups.push(on(IPC.JAVA_DOWNLOAD_PROGRESS, (data) => {
      const { downloaded, total } = data as { downloaded: number; total: number }
      setProgress({
        stage: 'Baixando Java 17...',
        current: downloaded,
        total,
        file: 'Temurin JRE 17'
      })
    }))

    cleanups.push(on(IPC.INSTALL_COMPLETE, () => {
      setProgress(null)
      setStatusMessage('Instalação concluída!')
    }))

    cleanups.push(on(IPC.INSTALL_ERROR, (data) => {
      const { message } = data as { message: string }
      setLaunchState('error')
      setStatusMessage(`Erro: ${message}`)
    }))

    cleanups.push(on(IPC.PACK_CHECK_UPDATE, (data) => {
      const updateData = data as {
        hasUpdate: boolean
        manifest: PackManifest
        isFirstInstall?: boolean
        addedFiles?: string[]
        removedFiles?: string[]
      }
      if (updateData.hasUpdate || updateData.isFirstInstall) {
        setPendingManifest(updateData.manifest)
        setUpdateDiff({
          addedFiles: updateData.addedFiles ?? [],
          removedFiles: updateData.removedFiles ?? []
        })
        setShowChangelog(true)
        setLaunchState('update-available')
        // O handlePlay está esperando essa promise — resolver quando usuário escolher
      } else {
        // Sem update: resolve automaticamente como 'skip' para o handlePlay continuar
        if (updateResolverRef.current) {
          updateResolverRef.current('skip')
          updateResolverRef.current = null
        }
      }
    }))

    cleanups.push(on(IPC.PACK_UPDATE_PROGRESS, (event) => {
      setProgress(event as ProgressEvent)
    }))

    cleanups.push(on(IPC.NETWORK_OFFLINE, (data) => {
      const { version } = data as { version: string }
      setIsOffline(true)
      setInstalledVersion(version)
    }))

    cleanups.push(on(IPC.GAME_EXIT, (data) => {
      const { status } = data as { status: string }
      if (status === 'running') {
        setLaunchState('running')
        setStatusMessage('Jogando...')
      } else if (status === 'closed') {
        setLaunchState('idle')
        setStoppingGame(false)
        setStatusMessage('')
        setProgress(null)
      }
    }))

    cleanups.push(on(IPC.GAME_CRASH, (data) => {
      const crashInfo = data as { log: string; logPath: string }
      setCrashData(crashInfo)
      setStoppingGame(false)
      setLaunchState('idle')
    }))

    cleanups.push(on(IPC.UPDATER_STATUS, (data) => {
      const update = data as { status: string; info?: { version: string } }
      setLauncherUpdateInfo(update)
    }))

    const getUpdateBadgeText = () => {
    if (!availablePackUpdate) return ''
    const { isFirstInstall, addedCount, removedCount } = availablePackUpdate
    if (isFirstInstall && addedCount > 0) {
      return `📦 Modpack pronto para instalar (${addedCount} mods)`
    }
    if (addedCount > 0 && removedCount > 0) {
      return `📦 Atualização disponível (+${addedCount} / -${removedCount} mods)`
    }
    if (addedCount > 0) {
      return `📦 ${addedCount} mod${addedCount > 1 ? 's' : ''} novo${addedCount > 1 ? 's' : ''} disponível${addedCount > 1 ? 'is' : ''}`
    }
    if (removedCount > 0) {
      return `📦 ${removedCount} mod${removedCount > 1 ? 's' : ''} removido${removedCount > 1 ? 's' : ''} no modpack`
    }
    return '📦 Atualização do modpack disponível'
  }

  return () => cleanups.forEach((cleanup) => cleanup())
  }, [on, IPC])

  const handlePlay = useCallback(async () => {
    if (launchState !== 'idle' && launchState !== 'error') return

    setLaunchState('checking')
    setStatusMessage('Verificando instalação...')
    setProgress(null)

    try {
      setLaunchState('installing')

      // Antes de invocar, registrar handler de update que vai pausar o fluxo
      let updateAction: 'apply' | 'skip' | null = null
      const updatePromise = new Promise<'apply' | 'skip'>((resolve) => {
        updateResolverRef.current = resolve
      })

      // Disparar instalação - vai emitir PACK_CHECK_UPDATE se tiver update
      await invoke(IPC.INSTALL_START)

      // Se chegou aqui E tem update pendente, espera o usuário decidir
      if (updateResolverRef.current !== null) {
        // modal já está aberto - aguarda escolha
        updateAction = await updatePromise
        updateResolverRef.current = null
      }

      if (updateAction === 'apply') {
        // handleApplyUpdate vai tratar download + launch
        return
      }

      // Sem update pendente ou usuário pulou - lança direto
      setLaunchState('launching')
      setStatusMessage('Iniciando Minecraft...')
      // Não aguarda o retorno do GAME_LAUNCH — o listener de GAME_EXIT cuida do estado
      invoke(IPC.GAME_LAUNCH, { autoConnect }).catch((err: Error) => {
        setLaunchState('error')
        setStatusMessage(`Erro ao iniciar: ${err.message}`)
      })
      // Estado 'running' será setado pelo evento GAME_EXIT { status: 'running' }

    } catch (err) {
      setLaunchState('error')
      setStatusMessage(`Erro ao iniciar: ${(err as Error).message}`)
    }
  }, [launchState, invoke, IPC, autoConnect])

  const handleApplyUpdate = async () => {
    if (!pendingManifest) return
    setShowChangelog(false)

    // Sinaliza ao handlePlay que o usuário escolheu aplicar
    if (updateResolverRef.current) {
      updateResolverRef.current('apply')
    }

    setLaunchState('updating')
    setStatusMessage('Atualizando modpack...')

    try {
      await invoke(IPC.PACK_APPLY_UPDATE, pendingManifest)
      setInstalledVersion(pendingManifest.version)
      setPendingManifest(null)
      setAvailablePackUpdate(null)
      setLaunchState('launching')
      setStatusMessage('Iniciando Minecraft...')
      invoke(IPC.GAME_LAUNCH, { autoConnect }).catch((err: Error) => {
        setLaunchState('error')
        setStatusMessage(`Erro ao iniciar: ${err.message}`)
      })
    } catch (err) {
      setLaunchState('error')
      setStatusMessage(`Erro ao atualizar: ${(err as Error).message}`)
    }
  }

  const handleSkipUpdate = async () => {
    setShowChangelog(false)
    setPendingManifest(null)

    // Sinaliza ao handlePlay que o usuário pulou o update
    if (updateResolverRef.current) {
      updateResolverRef.current('skip')
      // handlePlay vai continuar e lançar o jogo
      return
    }

    // Fallback se chamado fora do fluxo
    setLaunchState('launching')
    setStatusMessage('Iniciando Minecraft...')
    try {
      await invoke(IPC.GAME_LAUNCH, { autoConnect })
      setLaunchState('running')
      setStatusMessage('Jogando...')
    } catch (err) {
      setLaunchState('error')
      setStatusMessage(`Erro ao iniciar: ${(err as Error).message}`)
    }
  }

  const handleForceStop = async () => {
    if (stoppingGame) return
    setStoppingGame(true)
    setStatusMessage('Encerrando Minecraft...')
    try {
      await invoke(IPC.GAME_STOP)
    } catch (err) {
      setStatusMessage(`Erro ao encerrar: ${(err as Error).message}`)
    } finally {
      setStoppingGame(false)
    }
  }

  const isPlayDisabled = launchState !== 'idle' && launchState !== 'error' && launchState !== 'update-available'

  const getPlayButtonText = () => {
    switch (launchState) {
      case 'checking': return '⏳ Verificando...'
      case 'installing': return '📦 Instalando...'
      case 'updating': return '🔄 Atualizando...'
      case 'launching': return '🚀 Iniciando...'
      case 'running': return '🎮 Jogando...'
      case 'error': return '▶ TENTAR NOVAMENTE'
      default: return '▶ JOGAR'
    }
  }

  const getUpdateBadgeText = () => {
    if (!availablePackUpdate) return ''
    const { isFirstInstall, addedCount, removedCount } = availablePackUpdate
    if (isFirstInstall && addedCount > 0) {
      return `📦 Modpack pronto para instalar (${addedCount} mods)`
    }
    if (addedCount > 0 && removedCount > 0) {
      return `📦 Atualização disponível (+${addedCount} / -${removedCount} mods)`
    }
    if (addedCount > 0) {
      return `📦 ${addedCount} mod${addedCount > 1 ? 's' : ''} novo${addedCount > 1 ? 's' : ''} disponível${addedCount > 1 ? 'is' : ''}`
    }
    if (removedCount > 0) {
      return `📦 ${removedCount} mod${removedCount > 1 ? 's' : ''} removido${removedCount > 1 ? 's' : ''} no modpack`
    }
    return '📦 Atualização do modpack disponível'
  }

  return (
    <div style={styles.container}>
      {/* Barra de título customizada */}
      <TitleBar onOpenSettings={onOpenSettings} />

      {/* Banner offline */}
      {isOffline && (
        <div style={styles.offlineBanner}>
          ⚠ Sem conexão — jogando com os arquivos já instalados
        </div>
      )}

      {/* Banner de update do launcher */}
      {launcherUpdateInfo && (launcherUpdateInfo.status === 'available' || launcherUpdateInfo.status === 'ready') && (
        <UpdateBanner status={launcherUpdateInfo} />
      )}

      {/* Conteúdo principal */}
      <div style={styles.content}>
        {/* Header com logo e perfil */}
        <div style={styles.header}>
          <div style={styles.logoArea}>
            <h1 style={styles.logoText}>
              <span style={{ color: '#5a8a3c' }}>Bigorna</span>
              <span style={{ color: '#f0f0f0' }}>Craft</span>
            </h1>
            <p style={styles.splashText}>{splashText}</p>
          </div>

          <div style={styles.profileBadge} onClick={onOpenSettings} title="Configurações do perfil">
            <PlayerAvatar nick={profile.nick} size={28} borderColor="#000" />
            <div>
              <div style={styles.nickName}>{profile.nick}</div>
            </div>
          </div>
        </div>

        {/* Botão JOGAR */}
        <div style={styles.playSection}>
          {/* Aviso discreto de atualização de mods detectada ao abrir */}
          {availablePackUpdate && launchState === 'idle' && (
            <button
              type="button"
              onClick={handlePlay}
              style={styles.updateBadge}
              title="Clique para verificar e instalar as novidades do modpack"
            >
              {getUpdateBadgeText()}
            </button>
          )}

          <button
            className="mc-button mc-button--primary"
            onClick={handlePlay}
            disabled={isPlayDisabled}
            style={styles.playButton}
          >
            {getPlayButtonText()}
          </button>

          {/* Botão para forçar fechamento quando o jogo estiver iniciando/rodando */}
          {(launchState === 'launching' || launchState === 'running') && (
            <button
              className="mc-button mc-button--danger"
              onClick={handleForceStop}
              disabled={stoppingGame}
              style={styles.stopButton}
              title="Encerra o processo do Minecraft à força caso ele trave"
            >
              {stoppingGame ? '⏳ Encerrando...' : '⏹ Forçar fechamento'}
            </button>
          )}

          {/* Opção de entrar direto no servidor */}
          <label
            onClick={!isPlayDisabled ? toggleAutoConnect : undefined}
            style={{
              ...styles.autoConnectToggle,
              opacity: isPlayDisabled ? 0.6 : 1,
              cursor: isPlayDisabled ? 'default' : 'pointer'
            }}
          >
            <span style={{
              ...styles.checkbox,
              background: autoConnect ? 'var(--color-grass)' : '#1a1a1a',
              borderColor: autoConnect ? '#7ec850' : '#555'
            }}>
              {autoConnect ? '✓' : ''}
            </span>
            <span>Entrar direto no servidor ao abrir</span>
          </label>

          {/* Barra de progresso */}
          {progress && (
            <div style={styles.progressSection}>
              <ProgressBar progress={progress} />
            </div>
          )}

          {/* Mensagem de status */}
          {statusMessage && !progress && (
            <p style={{
              ...styles.statusText,
              color: launchState === 'error' ? 'var(--color-red)' : 'var(--color-text-dim)'
            }}>
              {statusMessage}
            </p>
          )}
        </div>

        {/* Footer com status do servidor e Discord */}
        <div style={styles.footer}>
          <ServerStatus />
          <div style={styles.footerRight}>
            {SERVER_CONFIG.DISCORD_URL && (
              <button
                className="mc-button"
                onClick={() => invoke(IPC.SHELL_OPEN_EXTERNAL, SERVER_CONFIG.DISCORD_URL)}
                style={styles.discordBtn}
                title="Entrar no Discord do servidor"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  style={{ flexShrink: 0 }}
                  aria-hidden="true"
                >
                  <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
                </svg>
                <span>Discord</span>
              </button>
            )}
            <p style={styles.footerVersion}>
              BigornaCraft Launcher • MC 1.20.1 Forge
            </p>
          </div>
        </div>
      </div>

      {/* Modal de changelog/update */}
      {showChangelog && pendingManifest && (
        <ChangelogModal
          manifest={pendingManifest}
          currentVersion={installedVersion}
          addedFiles={updateDiff.addedFiles}
          removedFiles={updateDiff.removedFiles}
          onUpdate={handleApplyUpdate}
          onSkip={handleSkipUpdate}
        />
      )}

      {/* Modal de crash */}
      {crashData && (
        <CrashModal
          log={crashData.log}
          logPath={crashData.logPath}
          onClose={() => setCrashData(null)}
        />
      )}
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    width: '100vw',
    height: '100vh',
    background: 'var(--color-bg)',
    backgroundImage: backgroundImage ? `url(${backgroundImage})` : undefined,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  },
  offlineBanner: {
    background: '#3d2a00',
    color: 'var(--color-amber)',
    padding: '6px 16px',
    fontSize: 12,
    textAlign: 'center',
    borderBottom: '1px solid #6a4800',
  },
  content: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    padding: '24px 32px',
    gap: 24,
    overflow: 'hidden',
  },
  header: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  logoArea: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  logoText: {
    fontSize: 40,
    fontFamily: 'var(--font-minecraft)',
    textShadow: '3px 3px 0 rgba(0,0,0,0.8)',
    letterSpacing: 2,
    lineHeight: 1,
  },
  splashText: {
    color: 'var(--color-gold)',
    fontSize: 11,
    transform: 'rotate(-2deg)',
    transformOrigin: 'left center',
    textShadow: '1px 1px 0 rgba(0,0,0,0.8)',
    marginLeft: 8,
  },
  profileBadge: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    background: 'var(--color-panel)',
    padding: '8px 12px',
    border: '1px solid var(--color-border)',
    cursor: 'pointer',
  },
  avatar: {
    fontSize: 24,
  },
  avatarImg: {
    width: 28,
    height: 28,
    imageRendering: 'pixelated',
    border: '1px solid #000',
    display: 'block',
  },
  nickName: {
    color: 'var(--color-text)',
    fontSize: 14,
    fontFamily: 'var(--font-minecraft)',
  },
  versionTag: {
    color: 'var(--color-text-dim)',
    fontSize: 10,
    marginTop: 2,
  },
  playSection: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
  playButton: {
    minWidth: 280,
    padding: '16px 48px',
    fontSize: 22,
    letterSpacing: 2,
  },
  updateBadge: {
    background: 'rgba(42, 61, 26, 0.92)',
    border: '1px solid var(--color-grass)',
    color: '#d8f5c2',
    fontSize: 11,
    fontFamily: 'inherit',
    padding: '5px 12px',
    cursor: 'pointer',
    textShadow: '1px 1px 0 #000',
    boxShadow: '2px 2px 0 rgba(0, 0, 0, 0.6)',
  },
  stopButton: {
    fontSize: 11,
    padding: '6px 16px',
    letterSpacing: 0.5,
  },
  autoConnectToggle: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    fontSize: 12,
    color: 'var(--color-text)',
    background: 'rgba(18, 18, 18, 0.78)',
    padding: '6px 12px',
    border: '1px solid var(--color-border)',
    userSelect: 'none',
    textShadow: '1px 1px 0 #000',
  },
  checkbox: {
    width: 14,
    height: 14,
    border: '1px solid #555',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: 10,
    color: '#fff',
    fontWeight: 'bold',
    lineHeight: 1,
  },
  progressSection: {
    width: '100%',
    maxWidth: 500,
  },
  statusText: {
    fontSize: 12,
    textAlign: 'center',
  },
  footer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexShrink: 0,
    gap: 12,
  },
  footerRight: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
  },
  discordBtn: {
    backgroundColor: '#5865F2',
    fontSize: 12,
    padding: '5px 12px',
    gap: 7,
    letterSpacing: 1,
    lineHeight: 1,
  },
  footerVersion: {
    color: 'var(--color-text-dim)',
    fontSize: 11,
    textShadow: '1px 1px 0 #000, -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000',
  },
}
