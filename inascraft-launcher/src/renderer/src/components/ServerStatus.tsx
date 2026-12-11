import React, { useState, useEffect } from 'react'
import { useElectron } from '../hooks/useElectron'
import type { ServerStatus as ServerStatusType } from '../../../shared/types'
import { SERVER_CONFIG } from '../../../shared/constants'
import { PlayerAvatar } from './PlayerAvatar'

export function ServerStatus() {
  const { invoke, IPC } = useElectron()
  const [status, setStatus] = useState<ServerStatusType | null>(null)
  const [checking, setChecking] = useState(false)
  const [copied, setCopied] = useState(false)
  const [showPlayersTooltip, setShowPlayersTooltip] = useState(false)

  const serverConfigured = SERVER_CONFIG.IP !== 'YOUR_SERVER_IP'
  const serverAddress = SERVER_CONFIG.PORT === 25565
    ? SERVER_CONFIG.IP
    : `${SERVER_CONFIG.IP}:${SERVER_CONFIG.PORT}`

  async function handleCopyIp() {
    try {
      await invoke(IPC.CLIPBOARD_WRITE, serverAddress)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* ignorar */ }
  }

  useEffect(() => {
    if (!serverConfigured) return

    checkStatus()
    // Verificar a cada 60 segundos
    const interval = setInterval(checkStatus, 60_000)
    return () => clearInterval(interval)
  }, [])

  async function checkStatus() {
    if (checking) return
    setChecking(true)
    try {
      const result = await invoke<ServerStatusType>(IPC.SERVER_STATUS)
      setStatus(result)
    } catch {
      setStatus({ online: false })
    } finally {
      setChecking(false)
    }
  }

  if (!serverConfigured) {
    return (
      <div style={styles.container}>
        <div style={{ ...styles.dot, background: '#555' }} />
        <span style={styles.label}>Servidor não configurado</span>
      </div>
    )
  }

  if (!status) {
    return (
      <div style={styles.container}>
        <div style={{ ...styles.dot, background: '#888', animation: 'blink 1s infinite' }} />
        <span style={styles.label}>Verificando servidor...</span>
      </div>
    )
  }

  const hasOnlinePlayers = Boolean(status.online && (status.players ?? 0) > 0)
  const playerList = status.playerList ?? []
  const hiddenCount = Math.max(0, (status.players ?? 0) - playerList.length)

  return (
    <div style={styles.container}>
      <div
        style={{
          ...styles.dot,
          background: status.online ? '#5a8a3c' : '#cc3333',
          boxShadow: status.online ? '0 0 4px #5a8a3c' : undefined
        }}
      />
      <span
        style={styles.label}
        onMouseEnter={() => { if (hasOnlinePlayers) setShowPlayersTooltip(true) }}
        onMouseLeave={() => setShowPlayersTooltip(false)}
      >
        {status.online ? (
          <>
            <span style={{ color: 'var(--color-grass)' }}>Online</span>
            {status.players !== undefined && (
              <span
                style={{
                  color: hasOnlinePlayers ? '#ccc' : '#888',
                  borderBottom: hasOnlinePlayers ? '1px dotted #888' : undefined,
                  cursor: hasOnlinePlayers ? 'default' : undefined
                }}
              >
                {' '}· {status.players}/{status.maxPlayers ?? '?'} jogadores
              </span>
            )}
          </>
        ) : (
          <span style={{ color: 'var(--color-red)' }}>Offline</span>
        )}

        {/* Tooltip com jogadores online */}
        {showPlayersTooltip && hasOnlinePlayers && (
          <div style={styles.tooltip}>
            <div style={styles.tooltipHeader}>
              JOGADORES ONLINE ({status.players}/{status.maxPlayers ?? '?'})
            </div>
            {playerList.length > 0 ? (
              <div style={styles.playerList}>
                {playerList.map((name) => (
                  <div key={name} style={styles.playerRow}>
                    <PlayerAvatar nick={name} size={16} borderColor="#000" />
                    <span style={styles.playerName}>{name}</span>
                  </div>
                ))}
                {hiddenCount > 0 && (
                  <span style={styles.morePlayers}>
                    + {hiddenCount} outro{hiddenCount > 1 ? 's' : ''}...
                  </span>
                )}
              </div>
            ) : (
              <span style={styles.morePlayers}>Lista oculta pelo servidor</span>
            )}
          </div>
        )}
      </span>

      <button
        style={styles.refreshBtn}
        onClick={checkStatus}
        disabled={checking}
        title="Atualizar status"
      >
        ↻
      </button>

      <button
        style={styles.copyBtn}
        onClick={handleCopyIp}
        title={`Copiar IP (${serverAddress})`}
      >
        {copied ? '✓ IP copiado!' : '📋 Copiar IP'}
      </button>
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 11,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 0, // pixel art — quadrado
    flexShrink: 0,
  },
  label: {
    color: 'var(--color-text)',
    textShadow: '1px 1px 0 #000, -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000',
  },
  refreshBtn: {
    background: 'transparent',
    border: 'none',
    color: 'var(--color-text-dim)',
    cursor: 'pointer',
    fontSize: 12,
    padding: '0 2px',
    textShadow: '1px 1px 0 #000',
  },
  copyBtn: {
    background: 'rgba(18, 18, 18, 0.8)',
    border: '1px solid #444',
    color: 'var(--color-text)',
    cursor: 'pointer',
    fontSize: 10,
    padding: '2px 6px',
    marginLeft: 4,
    fontFamily: 'inherit',
  },
  tooltip: {
    position: 'absolute',
    bottom: 'calc(100% + 8px)',
    left: 0,
    minWidth: 180,
    maxWidth: 260,
    background: 'rgba(20, 20, 20, 0.96)',
    border: '2px solid #111',
    boxShadow: '2px 2px 0 #555, inset 1px 1px 0 rgba(255,255,255,0.08)',
    padding: '8px 10px',
    zIndex: 40,
    textShadow: 'none',
    pointerEvents: 'none',
  },
  tooltipHeader: {
    fontSize: 9,
    color: '#888',
    letterSpacing: 1,
    marginBottom: 6,
    borderBottom: '1px solid #333',
    paddingBottom: 4,
  },
  playerList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 5,
    maxHeight: 180,
    overflowY: 'auto',
  },
  playerRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 7,
  },
  playerName: {
    color: 'var(--color-text)',
    fontSize: 11,
  },
  morePlayers: {
    color: '#888',
    fontSize: 10,
    marginTop: 2,
  },
}
