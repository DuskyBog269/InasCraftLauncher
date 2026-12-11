import { ipcMain, dialog, shell, app } from 'electron'
import os from 'os'
import { existsSync, mkdirSync } from 'fs'
import { readdir, lstat, rm } from 'fs/promises'
import { join, resolve, parse, sep } from 'path'
import { spawn } from 'child_process'
import { IPC } from '../../shared/ipc-channels'
import { store, getInstallDir, getRecommendedRam } from '../store'
import { isGameRunning } from '../game/game-launcher'

function normalizePath(p: string): string {
  const resolved = resolve(p).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isSameOrParent(parent: string, child: string): boolean {
  const normParent = normalizePath(parent)
  const normChild = normalizePath(child)
  return normChild === normParent || normChild.startsWith(normParent + sep)
}

function getProtectedDirs(): string[] {
  const safeGetPath = (name: Parameters<typeof app.getPath>[0]): string | null => {
    try {
      return app.getPath(name)
    } catch {
      return null
    }
  }

  const appDataDir = safeGetPath('appData')
  const homeDir = safeGetPath('home')

  const dirs = [
    homeDir,
    appDataDir,
    appDataDir ? join(appDataDir, '.minecraft') : null,
    appDataDir ? join(appDataDir, 'minecraft') : null,
    homeDir ? join(homeDir, '.minecraft') : null,
    safeGetPath('desktop'),
    safeGetPath('documents'),
    safeGetPath('downloads'),
    safeGetPath('music'),
    safeGetPath('pictures'),
    safeGetPath('videos'),
    safeGetPath('temp'),
    os.tmpdir(),
    process.env.LOCALAPPDATA,
    process.env.PROGRAMFILES,
    process.env['PROGRAMFILES(X86)'],
    process.env.SYSTEMROOT,
    process.env.WINDIR
  ].filter((d): d is string => Boolean(d))

  if (process.platform === 'win32') {
    const sysDrive = process.env.SYSTEMDRIVE || 'C:'
    dirs.push(join(sysDrive + '\\', 'Users'))
  }

  return dirs
}

function isSafeToDeleteDir(dirPath: string): boolean {
  if (!dirPath || typeof dirPath !== 'string') return false
  const resolved = resolve(dirPath)
  if (!existsSync(resolved)) return false

  // Nunca apagar raiz de disco (ex: C:\ ou /)
  if (parse(resolved).root === resolved) return false

  const normTarget = normalizePath(resolved)
  for (const protectedDir of getProtectedDirs()) {
    if (normTarget === normalizePath(protectedDir)) return false
  }

  // Nunca apagar pasta que contenha o executável ou o código-fonte do app
  if (isSameOrParent(resolved, process.execPath)) return false
  if (isSameOrParent(resolved, app.getAppPath())) return false

  return true
}

function getCleanupTargetDirs(): { paths: string[]; skippedUnsafe: string[] } {
  const appData = app.getPath('appData')
  const userData = app.getPath('userData')
  const configuredInstallDir = store.get('installDir') as string | undefined

  const candidates: string[] = [
    configuredInstallDir ?? join(appData, 'InasCraft'),
    userData,
    join(appData, 'InasCraft'),
    join(appData, 'BigornaCraft'),
    join(appData, 'inascraft-launcher')
  ]

  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    candidates.push(
      join(process.env.LOCALAPPDATA, 'inascraft-launcher-updater'),
      join(process.env.LOCALAPPDATA, 'bigornacraft-updater'),
      join(process.env.LOCALAPPDATA, 'BigornaCraft-updater')
    )
  }

  const seen = new Set<string>()
  const paths: string[] = []
  const skippedUnsafe: string[] = []

  for (const candidate of candidates) {
    if (!candidate) continue
    const resolved = resolve(candidate)
    const key = normalizePath(resolved)
    if (seen.has(key)) continue
    seen.add(key)

    if (!existsSync(resolved)) continue

    if (isSafeToDeleteDir(resolved)) {
      paths.push(resolved)
    } else if (configuredInstallDir && key === normalizePath(configuredInstallDir)) {
      skippedUnsafe.push(resolved)
    }
  }

  // Remover caminhos filhos se uma pasta pai já está na lista (evita contagem/exclusão duplicada)
  const dedupedPaths = paths.filter(
    (p) => !paths.some((other) => other !== p && isSameOrParent(other, p))
  )

  return { paths: dedupedPaths, skippedUnsafe }
}

async function getDirectorySize(dirPath: string): Promise<number> {
  let total = 0
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(dirPath, entry.name)
      try {
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          total += await getDirectorySize(fullPath)
        } else if (entry.isFile()) {
          const st = await lstat(fullPath)
          total += st.size
        }
      } catch { /* ignorar arquivos inacessíveis */ }
    }
  } catch { /* ignorar pastas inacessíveis */ }
  return total
}

function spawnPostExitCleanup(paths: string[]): void {
  if (paths.length === 0) return

  if (process.platform === 'win32') {
    const psScript = [
      '$pidToWait = [int]$env:CLEANUP_PID',
      'try { Wait-Process -Id $pidToWait -Timeout 15 -ErrorAction SilentlyContinue } catch {}',
      'Start-Sleep -Milliseconds 500',
      '$paths = $env:CLEANUP_PATHS | ConvertFrom-Json',
      'if ($paths -is [string]) { $paths = @($paths) }',
      'foreach ($p in $paths) {',
      '  for ($i = 0; $i -lt 6; $i++) {',
      '    if (-not (Test-Path -LiteralPath $p)) { break }',
      '    Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue',
      '    Start-Sleep -Milliseconds 500',
      '  }',
      '}'
    ].join('\n')

    const encodedScript = Buffer.from(psScript, 'utf16le').toString('base64')
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encodedScript],
      {
        cwd: os.tmpdir(),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          CLEANUP_PID: String(process.pid),
          CLEANUP_PATHS: JSON.stringify(paths)
        }
      }
    )
    child.unref()
  } else {
    const shScript =
      'pid="$1"; shift; i=0; while kill -0 "$pid" 2>/dev/null && [ $i -lt 30 ]; do sleep 0.5; i=$((i+1)); done; sleep 0.5; for p in "$@"; do rm -rf "$p"; done'
    const child = spawn('sh', ['-c', shScript, '_', String(process.pid), ...paths], {
      cwd: os.tmpdir(),
      detached: true,
      stdio: 'ignore'
    })
    child.unref()
  }
}

const ALLOWED_GAME_SUBFOLDERS = new Set([
  'mods',
  'shaderpacks',
  'resourcepacks',
  'screenshots',
  'saves',
  'logs',
  'launcher-logs'
])

export function registerSettingsHandlers(): void {
  /** Obter todas as configurações salvas */
  ipcMain.handle(IPC.SETTINGS_GET, async () => {
    return {
      installDir: getInstallDir(),
      ramMb: store.get('ramMb') ?? getRecommendedRam(),
      launchBehavior: store.get('launchBehavior') ?? 'minimize',
      profile: store.get('profile'),
      installedVersion: store.get('installedVersion'),
      systemRamMb: Math.floor(os.totalmem() / 1024 / 1024),
      recommendedRamMb: getRecommendedRam()
    }
  })

  /** Salvar uma ou mais configurações */
  ipcMain.handle(IPC.SETTINGS_SET, async (_event, partial: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(partial)) {
      store.set(key, value)
    }
    return true
  })

  /** Obter RAM total do sistema (para o slider) */
  ipcMain.handle(IPC.SETTINGS_GET_SYSTEM_RAM, async () => {
    return {
      totalMb: Math.floor(os.totalmem() / 1024 / 1024),
      recommendedMb: getRecommendedRam()
    }
  })

  /** Abrir pasta do jogo (ou uma subpasta permitida) no explorador de arquivos */
  ipcMain.handle(IPC.SETTINGS_OPEN_GAME_FOLDER, async (_event, subfolder?: string) => {
    const dir = getInstallDir()
    if (subfolder) {
      if (!ALLOWED_GAME_SUBFOLDERS.has(subfolder)) {
        throw new Error(`Subpasta não permitida: ${subfolder}`)
      }
      const targetDir = join(dir, subfolder)
      if (!existsSync(targetDir)) {
        mkdirSync(targetDir, { recursive: true })
      }
      await shell.openPath(targetDir)
      return
    }
    await shell.openPath(dir)
  })

  /** Abrir diálogo para escolher pasta de instalação */
  ipcMain.handle(IPC.SETTINGS_CHOOSE_FOLDER, async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      title: 'Escolher pasta de instalação do BigornaCraft'
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  /** Abrir diálogo para escolher skin (.png) */
  ipcMain.handle(IPC.SETTINGS_CHOOSE_SKIN, async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      title: 'Escolher skin (arquivo .png 64x64)',
      filters: [{ name: 'Imagem PNG', extensions: ['png'] }]
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  /** Listar pastas criadas pelo launcher e calcular tamanho total para a Zona de Perigo */
  ipcMain.handle(IPC.SETTINGS_GET_CLEANUP_INFO, async () => {
    const { paths, skippedUnsafe } = getCleanupTargetDirs()
    let totalBytes = 0
    for (const p of paths) {
      totalBytes += await getDirectorySize(p)
    }
    return { paths, skippedUnsafe, totalBytes }
  })

  /**
   * Apagar todos os arquivos criados pelo launcher (pasta do jogo + AppData/userData)
   * e encerrar o launcher automaticamente.
   */
  ipcMain.handle(IPC.SETTINGS_UNINSTALL_DATA, async () => {
    if (isGameRunning()) {
      throw new Error('Feche o Minecraft antes de apagar os arquivos do launcher.')
    }

    const userData = resolve(app.getPath('userData'))
    const { paths } = getCleanupTargetDirs()

    // Limpar configurações salvas antes de encerrar
    try {
      store.clear()
    } catch { /* ignorar */ }

    const postExitPaths: string[] = []

    for (const dirPath of paths) {
      // Adiar exclusão do userData (ou pastas que o contenham) para após o fechamento do Electron,
      // pois o Chromium mantém arquivos abertos/bloqueados enquanto o launcher está rodando
      if (isSameOrParent(dirPath, userData) || isSameOrParent(userData, dirPath)) {
        postExitPaths.push(dirPath)
        continue
      }

      try {
        await rm(dirPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 })
      } catch (err) {
        console.warn(`[Cleanup] Falha imediata ao remover ${dirPath}, tentando após fechar:`, (err as Error).message)
        postExitPaths.push(dirPath)
      }
    }

    // Garantir que userData sempre seja removido após fechar
    if (!postExitPaths.some((p) => normalizePath(p) === normalizePath(userData))) {
      postExitPaths.push(userData)
    }

    spawnPostExitCleanup(postExitPaths)

    // Encerrar o launcher logo após responder ao renderer
    setTimeout(() => {
      app.exit(0)
    }, 300)

    return { success: true, removedPaths: paths }
  })
}
