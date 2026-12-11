import { existsSync, mkdirSync, appendFileSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { spawn, execSync, ChildProcess } from 'child_process'
import type { PlayerProfile } from '../../shared/types'
import { PACK_CONFIG, SERVER_CONFIG } from '../../shared/constants'

export type GameEventCallback = (event: 'start' | 'exit' | 'crash', data?: unknown) => void

/** Log de saída do processo do jogo */
let gameLogPath = ''

/** Processo do jogo */
let gameProcess: ChildProcess | null = null

/** Indica se o encerramento foi solicitado manualmente pelo usuário */
let forceStopped = false

/**
 * Iniciar o Minecraft com o perfil offline fornecido.
 * Constrói o comando Java manualmente para garantir que os argumentos JVM do Forge sejam passados corretamente.
 */
export async function launchGame(
  installDir: string,
  javaPath: string,
  profile: PlayerProfile,
  ramMb: number,
  onEvent: GameEventCallback,
  onLog: (line: string) => void,
  autoConnect = false,
  detached = false
): Promise<void> {
  const logsDir = join(installDir, 'launcher-logs')
  mkdirSync(logsDir, { recursive: true })
  cleanupOldLogs(logsDir, 10)
  ensureServersDat(installDir)

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  gameLogPath = join(logsDir, `game-${timestamp}.log`)

  const versionString = getForgeVersionString()
  const versionJsonPath = join(installDir, 'versions', versionString, `${versionString}.json`)

  if (!existsSync(versionJsonPath)) {
    throw new Error(`Version JSON não encontrado: ${versionJsonPath}`)
  }

  const versionData = JSON.parse(readFileSync(versionJsonPath, 'utf8'))
  const mainClass = versionData.mainClass || 'net.minecraft.client.main.Main'

  // Ler o assetIndex do vanilla JSON (o Forge não tem assetIndex próprio)
  const vanillaJsonPath = join(installDir, 'versions', PACK_CONFIG.MINECRAFT_VERSION, `${PACK_CONFIG.MINECRAFT_VERSION}.json`)
  const vanillaData = existsSync(vanillaJsonPath)
    ? JSON.parse(readFileSync(vanillaJsonPath, 'utf8'))
    : null
  const assetIndexId = vanillaData?.assetIndex?.id || PACK_CONFIG.MINECRAFT_VERSION

  // Construir argumentos JVM do version.json
  const jvmArgs = buildJvmArgs(versionData, installDir, ramMb)

  console.log('[Game] JVM args count:', jvmArgs.length)

  // Construir argumentos do jogo
  const gameArgs = buildGameArgs(versionData, profile, versionString, installDir, assetIndexId, autoConnect)

  // Construir classpath
  const classpath = buildClasspath(versionData, installDir)

  // Montar comando Java
  const javaArgs = [
    ...jvmArgs,
    '-cp', classpath,
    mainClass,
    ...gameArgs
  ]

  console.log('[Game] Comando completo:')
  console.log(javaPath, javaArgs.join(' '))

  console.log('[Game] Executando Java:', javaPath)
  console.log('[Game] Args:', javaArgs.join(' '))

  return new Promise((resolve, reject) => {
    try {
      // Criar logger de eventos
      const logEvent = (data: Buffer) => {
        const line = data.toString().trim()
        if (line) {
          logToFile(line)
          onLog(line)
        }
      }

      // Iniciar processo
      forceStopped = false
      gameProcess = spawn(
        javaPath,
        javaArgs,
        detached
          ? {
              cwd: installDir,
              detached: true,
              stdio: 'ignore'
            }
          : {
              cwd: installDir,
              stdio: ['pipe', 'pipe', 'pipe']
            }
      )

      let resolved = false

      const doResolve = () => {
        if (!resolved) {
          resolved = true
          resolve()
        }
      }

      if (!detached) {
        // Capturar saída
        gameProcess.stdout?.on('data', logEvent)
        gameProcess.stderr?.on('data', logEvent)
      }

      // Processo iniciou
      gameProcess.on('spawn', () => {
        console.log('[Game] Minecraft iniciado')
        if (detached) {
          gameProcess?.unref()
          onEvent('start')
          doResolve()
        } else {
          onEvent('start')
        }
      })

      if (!detached) {
        // Processo terminou
        gameProcess.on('close', (code) => {
          console.log(`[Game] Minecraft fechou com código: ${code}`)
          const stoppedManually = forceStopped
          forceStopped = false
          gameProcess = null
          doResolve()
          if (stoppedManually || code === 0 || code === null) {
            onEvent('exit')
          } else {
            const log = getLastLogLines(200)
            onEvent('crash', { code, log, logPath: gameLogPath })
          }
        })
      }

      gameProcess.on('error', (err) => {
        console.error('[Game] Erro ao iniciar:', err)
        gameProcess = null
        reject(err)
      })

    } catch (err) {
      reject(err)
    }
  })
}

/** Verificar se o processo do Minecraft está em execução */
export function isGameRunning(): boolean {
  return gameProcess !== null && gameProcess.exitCode === null && !gameProcess.killed
}

/** Parar o jogo à força se estiver rodando */
export function stopGame(): boolean {
  if (!gameProcess || gameProcess.exitCode !== null) {
    gameProcess = null
    return false
  }

  console.log('[Game] Forçando encerramento do processo...', gameProcess.pid)
  forceStopped = true
  const pid = gameProcess.pid

  try {
    if (process.platform === 'win32' && pid) {
      execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore', timeout: 5000 })
    } else {
      gameProcess.kill('SIGKILL')
    }
  } catch {
    try {
      gameProcess.kill('SIGKILL')
    } catch { /* ignorar se já encerrou */ }
  }

  return true
}

/** Construir argumentos JVM a partir do version.json */
function buildJvmArgs(versionData: any, installDir: string, ramMb: number): string[] {
  const args: string[] = []

  // Memória (pré-aloca no mínimo 1GB ou 2GB para evitar redimensionamentos de heap no carregamento)
  const initialRamMb = Math.min(ramMb, ramMb >= 4096 ? 2048 : 1024)
  args.push(`-Xmx${ramMb}M`)
  args.push(`-Xms${initialRamMb}M`)

  // Flags de otimização de Garbage Collector (G1GC / Aikar's Flags adaptadas para Modpacks Forge)
  args.push(
    '-XX:+UnlockExperimentalVMOptions',
    '-XX:+UseG1GC',
    '-XX:+ParallelRefProcEnabled',
    '-XX:MaxGCPauseMillis=50',
    '-XX:+DisableExplicitGC',
    '-XX:+AlwaysPreTouch',
    '-XX:G1NewSizePercent=20',
    '-XX:G1MaxNewSizePercent=40',
    '-XX:G1HeapRegionSize=32M',
    '-XX:G1ReservePercent=20',
    '-XX:G1HeapWastePercent=5',
    '-XX:G1MixedGCCountTarget=4',
    '-XX:InitiatingHeapOccupancyPercent=15',
    '-XX:G1MixedGCLiveThresholdPercent=90',
    '-XX:SurvivorRatio=32',
    '-XX:+PerfDisableSharedMem',
    '-Dfml.readTimeout=180'
  )

  // Extrair argumentos JVM do version.json
  const jvmArgList = versionData.arguments?.jvm || []

  const libDir = join(installDir, 'libraries')
  const nativesDir = join(installDir, 'natives')

  for (const arg of jvmArgList) {
    if (typeof arg === 'string') {
      let expanded = arg
        .replace(/\$\{library_directory\}/g, libDir)
        .replace(/\$\{natives_directory\}/g, nativesDir)
        .replace(/\$\{version_name\}/g, getForgeVersionString())

      // Substituir classpath_separator (ponto e vírgula no Windows)
      expanded = expanded.replace(/\$\{classpath_separator\}/g, ';')

      args.push(expanded)
    } else if (typeof arg === 'object' && arg.rules) {
      // Argumento com regras (por OS)
      // Simplificado: aceitar todos
      if (arg.value) {
        const values = Array.isArray(arg.value) ? arg.value : [arg.value]
        for (const v of values) {
          let expanded = v
            .replace(/\$\{library_directory\}/g, libDir)
            .replace(/\$\{natives_directory\}/g, nativesDir)
            .replace(/\$\{version_name\}/g, getForgeVersionString())
            .replace(/\$\{classpath_separator\}/g, ';')
          args.push(expanded)
        }
      }
    }
  }

  // Adicionar argumentos extras se ainda não estiverem presentes
  const hasAddOpens = args.some(a => a.includes('java.base/java.lang.invoke=ALL-UNNAMED'))
  if (!hasAddOpens) {
    args.push('--add-opens=java.base/java.lang.invoke=ALL-UNNAMED')
    args.push('--add-opens=java.base/java.lang=ALL-UNNAMED')
    args.push('--add-opens=java.base/java.io=ALL-UNNAMED')
    args.push('--add-opens=java.base/java.nio=ALL-UNNAMED')
    args.push('--add-opens=java.base/sun.nio.ch=ALL-UNNAMED')
    args.push('--add-opens=java.base/sun.security.util=ALL-UNNAMED')
  }

  return args
}

/** Construir argumentos do jogo */
function buildGameArgs(
  versionData: any,
  profile: PlayerProfile,
  versionString: string,
  installDir: string,
  assetIndexId: string,
  autoConnect = false
): string[] {
  const args: string[] = []

  // Argumentos padrão do Minecraft
  const gameArgList = versionData.arguments?.game || []

  for (const arg of gameArgList) {
    if (typeof arg === 'string') {
      args.push(arg)
    } else if (typeof arg === 'object' && arg.value) {
      const values = Array.isArray(arg.value) ? arg.value : [arg.value]
      args.push(...values)
    }
  }

  // Adicionar argumentos de autenticação offline
  args.push('--username', profile.nick)
  args.push('--uuid', profile.uuid)
  args.push('--accessToken', 'offline')
  args.push('--clientId', 'offline')
  args.push('--xuid', '') // Xbox Live - vazio para offline
  args.push('--userType', 'mojang')

  // Tipo de lançamento e versão
  args.push('--version', versionString)
  args.push('--gameDir', installDir)
  args.push('--assetsDir', join(installDir, 'assets'))
  args.push('--assetIndex', assetIndexId)

  // Launch mode
  args.push('--width', '854')
  args.push('--height', '480')
  args.push('--fullscreen', 'false')

  // Quick Play (conectar direto ao servidor no Minecraft 1.20+)
  if (autoConnect && SERVER_CONFIG.IP && SERVER_CONFIG.IP !== 'YOUR_SERVER_IP') {
    args.push('--quickPlayMultiplayer', `${SERVER_CONFIG.IP}:${SERVER_CONFIG.PORT}`)
  }

  return args
}

/** Construir classpath completo para o BootstrapLauncher */
function buildClasspath(versionData: any, installDir: string): string {
  const classpath: string[] = []
  const libDir = join(installDir, 'libraries')
  const versionDir = join(installDir, 'versions')

  // Verificar se é Forge moderno (usa BootstrapLauncher)
  const isModernForge = versionData.mainClass === 'cpw.mods.bootstraplauncher.BootstrapLauncher'

  // Primeiro, adicionar libraries do vanilla (que o Forge herda)
  const vanillaVersionPath = join(versionDir, PACK_CONFIG.MINECRAFT_VERSION, `${PACK_CONFIG.MINECRAFT_VERSION}.json`)
  if (existsSync(vanillaVersionPath)) {
    const vanillaData = JSON.parse(readFileSync(vanillaVersionPath, 'utf8'))
    for (const lib of vanillaData.libraries || []) {
      const artifact = lib.downloads?.artifact
      if (artifact?.path) {
        const jarPath = join(libDir, artifact.path)
        if (existsSync(jarPath) && !classpath.includes(jarPath)) {
          classpath.push(jarPath)
        }
      }
    }
  }

  // Adicionar libraries do Forge (version.json atual)
  for (const lib of versionData.libraries || []) {
    const artifact = lib.downloads?.artifact
    if (artifact?.path) {
      const jarPath = join(libDir, artifact.path)
      if (existsSync(jarPath) && !classpath.includes(jarPath)) {
        classpath.push(jarPath)
      }
    }
  }

  // NO FORGE MODERNO: não adicionar o client.jar vanilla, pois o Forge já carrega
  // o Minecraft pelos jars patched (client-srg, client-extra, forge-client)
  // Adicionar client.jar SÓ para versões antigas do Forge ou Minecraft vanilla
  if (!isModernForge) {
    const clientJar = join(versionDir, PACK_CONFIG.MINECRAFT_VERSION, `${PACK_CONFIG.MINECRAFT_VERSION}.jar`)
    if (existsSync(clientJar)) {
      classpath.push(clientJar)
    }
  }

  console.log('[Game] Classpath entries:', classpath.length)
  console.log('[Game] Is modern forge:', isModernForge)

  // Separador de classpath (ponto e vírgula no Windows)
  return classpath.join(';')
}

/** String de versão usada no launch (versão customizada Forge) */
function getForgeVersionString(): string {
  return `${PACK_CONFIG.MINECRAFT_VERSION}-forge-${PACK_CONFIG.MODLOADER_VERSION}`
}

/** Escrever linha no arquivo de log */
function logToFile(line: string): void {
  if (!gameLogPath) return
  try {
    appendFileSync(gameLogPath, line + '\n')
  } catch { /* ignorar erro de I/O no log */ }
}

/** Ler as últimas N linhas do log atual */
function getLastLogLines(n: number): string {
  if (!gameLogPath || !existsSync(gameLogPath)) return ''
  try {
    const content = readFileSync(gameLogPath, 'utf8')
    const lines = content.split('\n')
    return lines.slice(Math.max(0, lines.length - n)).join('\n')
  } catch {
    return ''
  }
}

/** Manter apenas os N arquivos de log mais recentes */
function cleanupOldLogs(logsDir: string, keepCount: number): void {
  try {
    const files = readdirSync(logsDir)
      .filter((f) => f.startsWith('game-') && f.endsWith('.log'))
      .sort()
    if (files.length >= keepCount) {
      const toRemove = files.slice(0, files.length - keepCount + 1)
      for (const file of toRemove) {
        try { unlinkSync(join(logsDir, file)) } catch { /* ignorar */ }
      }
    }
  } catch { /* ignorar */ }
}

/**
 * Criar servers.dat (formato NBT não-comprimido do Minecraft) caso ainda não exista,
 * para que o servidor oficial do InasCraft já apareça na lista de Multiplayer.
 */
function ensureServersDat(installDir: string): void {
  if (!SERVER_CONFIG.IP || SERVER_CONFIG.IP === 'YOUR_SERVER_IP') return
  const serversDatPath = join(installDir, 'servers.dat')
  if (existsSync(serversDatPath)) return

  try {
    const writeNbtString = (str: string): Buffer => {
      const strBuf = Buffer.from(str, 'utf8')
      const lenBuf = Buffer.alloc(2)
      lenBuf.writeUInt16BE(strBuf.length, 0)
      return Buffer.concat([lenBuf, strBuf])
    }

    const serverAddress = SERVER_CONFIG.PORT === 25565
      ? SERVER_CONFIG.IP
      : `${SERVER_CONFIG.IP}:${SERVER_CONFIG.PORT}`

    const parts: Buffer[] = [
      // Root TAG_Compound ("")
      Buffer.from([0x0a, 0x00, 0x00]),
      // TAG_List ("servers") of TAG_Compound (0x0a), length = 1
      Buffer.from([0x09]),
      writeNbtString('servers'),
      Buffer.from([0x0a, 0x00, 0x00, 0x00, 0x01]),
      // Entry 0: TAG_String ("name") = "BigornaCraft Server"
      Buffer.from([0x08]),
      writeNbtString('name'),
      writeNbtString('BigornaCraft Server'),
      // Entry 0: TAG_String ("ip") = serverAddress
      Buffer.from([0x08]),
      writeNbtString('ip'),
      writeNbtString(serverAddress),
      // Entry 0: TAG_Byte ("acceptTextures") = 1
      Buffer.from([0x01]),
      writeNbtString('acceptTextures'),
      Buffer.from([0x01]),
      // TAG_End (Entry 0) + TAG_End (Root)
      Buffer.from([0x00, 0x00])
    ]

    writeFileSync(serversDatPath, Buffer.concat(parts))
    console.log('[Game] servers.dat criado com o servidor BigornaCraft')
  } catch (e) {
    console.warn('[Game] Não foi possível criar servers.dat:', (e as Error).message)
  }
}