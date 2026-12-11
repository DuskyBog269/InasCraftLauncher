import { ipcMain, BrowserWindow, app } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import { store, getInstallDir, getRecommendedRam } from '../store'
import { launchGame, stopGame } from '../game/game-launcher'
import type { PlayerProfile, LaunchBehavior } from '../../shared/types'

let gameRunning = false

export function registerGameHandlers(mainWindow: BrowserWindow): void {
  /**
   * Lançar o jogo.
   * Respeita o comportamento configurado: minimizar, manter aberto ou fechar o launcher.
   */
  ipcMain.handle(IPC.GAME_LAUNCH, async (_event, options?: { autoConnect?: boolean }) => {
    if (gameRunning) {
      throw new Error('O jogo já está rodando')
    }

    const profile = store.get('profile') as PlayerProfile | undefined
    if (!profile) {
      throw new Error('Nenhum perfil configurado. Configure um nickname primeiro.')
    }

    const installDir = getInstallDir()
    const javaPath = store.get('javaPath') as string | undefined

    if (!javaPath) {
      throw new Error('Java não encontrado. Execute a instalação primeiro.')
    }

    const ramMb = (store.get('ramMb') as number | undefined) ?? getRecommendedRam()
    const autoConnect = Boolean(options?.autoConnect)
    const launchBehavior = (store.get('launchBehavior') as LaunchBehavior | undefined) ?? 'minimize'
    const shouldCloseLauncher = launchBehavior === 'close'

    gameRunning = true

    if (launchBehavior === 'minimize' && !mainWindow.isDestroyed()) {
      mainWindow.minimize()
    }

    const restoreIfMinimized = () => {
      if (launchBehavior === 'minimize' && !mainWindow.isDestroyed()) {
        mainWindow.restore()
        mainWindow.focus()
      }
    }

    try {
      await launchGame(
        installDir,
        javaPath,
        profile,
        ramMb,
        (event, data) => {
          switch (event) {
            case 'start':
              if (!mainWindow.isDestroyed()) {
                mainWindow.webContents.send(IPC.GAME_EXIT, { status: 'running' })
              }
              if (shouldCloseLauncher) {
                setTimeout(() => {
                  app.quit()
                }, 300)
              }
              break

            case 'exit':
              gameRunning = false
              restoreIfMinimized()
              if (!mainWindow.isDestroyed()) {
                mainWindow.webContents.send(IPC.GAME_EXIT, { status: 'closed', code: 0 })
              }
              break

            case 'crash':
              gameRunning = false
              restoreIfMinimized()
              if (!mainWindow.isDestroyed()) {
                mainWindow.webContents.send(IPC.GAME_CRASH, data)
              }
              break
          }
        },
        (line: string) => {
          // Transmitir logs ao renderer (últimas linhas para o modal de crash)
          if (!mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC.GAME_LOG, line)
          }
        },
        autoConnect,
        shouldCloseLauncher
      )
    } catch (err) {
      gameRunning = false
      restoreIfMinimized()
      throw err
    } finally {
      // Garantir que gameRunning seja resetado
      gameRunning = false
    }

    return { success: true }
  })

  /** Forçar encerramento do processo do jogo */
  ipcMain.handle(IPC.GAME_STOP, async () => {
    const stopped = stopGame()
    gameRunning = false
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.GAME_EXIT, { status: 'closed', code: 0 })
    }
    return { stopped }
  })

  /** Resetar estado (para debug/testing) */
  ipcMain.handle('game:reset-state', () => {
    gameRunning = false
    return { success: true }
  })
}
