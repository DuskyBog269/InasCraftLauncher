import React, { useState, useEffect } from 'react'

interface Props {
  nick: string
  size?: number
  borderColor?: string
}

/**
 * Cabeça pixel-art padrão (Steve) em SVG para uso offline ou enquanto carrega.
 * Evita qualquer flash de ícone de imagem quebrada.
 */
function DefaultSteveHead({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 8 8"
      shapeRendering="crispEdges"
      style={{ display: 'block' }}
      aria-hidden="true"
    >
      {/* Pele */}
      <rect width="8" height="8" fill="#c69676" />
      {/* Cabelo */}
      <rect x="0" y="0" width="8" height="2" fill="#3b2618" />
      <rect x="0" y="2" width="1" height="1" fill="#3b2618" />
      <rect x="7" y="2" width="1" height="1" fill="#3b2618" />
      {/* Olhos */}
      <rect x="1" y="4" width="1" height="1" fill="#ffffff" />
      <rect x="2" y="4" width="1" height="1" fill="#493d99" />
      <rect x="5" y="4" width="1" height="1" fill="#493d99" />
      <rect x="6" y="4" width="1" height="1" fill="#ffffff" />
      {/* Nariz */}
      <rect x="3" y="5" width="2" height="1" fill="#a9785a" />
      {/* Boca / barba */}
      <rect x="2" y="6" width="1" height="2" fill="#6b452d" />
      <rect x="3" y="6" width="2" height="1" fill="#8f5c43" />
      <rect x="5" y="6" width="1" height="2" fill="#6b452d" />
      <rect x="3" y="7" width="2" height="1" fill="#6b452d" />
    </svg>
  )
}

/**
 * Avatar de skin Minecraft com fallback automático:
 * 1. mc-heads.net
 * 2. minotar.net
 * 3. Cabeça pixel-art padrão (offline)
 */
export function PlayerAvatar({ nick, size = 28, borderColor = '#000' }: Props) {
  const trimmed = nick.trim()
  const [debouncedNick, setDebouncedNick] = useState(trimmed)
  const [providerIndex, setProviderIndex] = useState(0)
  const [loaded, setLoaded] = useState(false)

  // Debounce para evitar múltiplas requisições ao digitar o nick nas configurações
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedNick(trimmed)
    }, 350)
    return () => clearTimeout(timer)
  }, [trimmed])

  // Resetar estado quando o nick efetivo mudar
  useEffect(() => {
    setProviderIndex(0)
    setLoaded(false)
  }, [debouncedNick])

  const encoded = encodeURIComponent(debouncedNick || 'Steve')
  const providers = [
    `https://mc-heads.net/avatar/${encoded}/${size}`,
    `https://minotar.net/avatar/${encoded}/${size}`
  ]

  const currentUrl = providerIndex < providers.length ? providers[providerIndex] : null

  return (
    <div
      style={{
        width: size,
        height: size,
        position: 'relative',
        border: `1px solid ${borderColor}`,
        background: '#222',
        overflow: 'hidden',
        flexShrink: 0
      }}
    >
      {/* Fallback sempre presente por baixo até a imagem remota carregar */}
      {!loaded && <DefaultSteveHead size={size} />}

      {currentUrl && (
        <img
          key={currentUrl}
          src={currentUrl}
          alt={debouncedNick || 'Avatar'}
          width={size}
          height={size}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            imageRendering: 'pixelated',
            display: 'block',
            opacity: loaded ? 1 : 0
          }}
          onLoad={() => setLoaded(true)}
          onError={() => {
            setLoaded(false)
            setProviderIndex((prev) => prev + 1)
          }}
        />
      )}
    </div>
  )
}
