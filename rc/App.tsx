import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LogOut, RefreshCw, Sliders, Wifi, Zap, Power } from 'lucide-react';
import { AudioEngine } from './audio/AudioEngine';
import { BuilderOverlay } from './components/BuilderOverlay';
import { CameraBar } from './components/CameraBar';
import { DualScreenModal } from './components/DualScreenModal';
import { LiveConsoleDeck } from './components/LiveConsoleDeck';
import { TopBar } from './components/TopBar';
import { useWakeLock } from './hooks/useWakeLock';
import { LedMediaManager } from './stage/LedMediaManager';
import { StageCanvas } from './stage/StageCanvas';
import { exportProjectSourceZip } from './utils/exportSourceZip';
import {
  DualScreenPeerManager,
  type DualConnectionStatus,
  type DualScreenRole,
  type DualSyncMessage,
} from './sync/DualScreenPeer';
import {
  STAGE_STORAGE_KEY,
  type AppMode,
  type AudioMetrics,
  type AudioStatus,
  type BlockType,
  type CameraPresetId,
  type ConsoleState,
  type LaserGroupOverride,
  type LedMediaState,
  type LedWallConfig,
  type ProLaserModelId,
  type StageBlockConfig,
  type TrussConfig,
  type VoxelBlock,
} from './types/stage';

export default function App() {
  const [mode, setMode] = useState<AppMode>('builder');
  const [blocks, setBlocks] = useState<VoxelBlock[]>([]);
  const [undoStack, setUndoStack] = useState<VoxelBlock[][]>([]);
  const [redoStack, setRedoStack] = useState<VoxelBlock[][]>([]);
  const [selectedBlockType, setSelectedBlockType] = useState<BlockType>('stage_block');
  const [stageConfig, setStageConfig] = useState<StageBlockConfig>({
    shape: 'cube',
    scaleW: 2,
    scaleH: 1,
  });
  const [ledConfig, setLedConfig] = useState<LedWallConfig>({
    width: 4,
    height: 2,
    useMedia: false,
  });
  const [trussConfig, setTrussConfig] = useState<TrussConfig>({
    subType: 'truss_vertical',
    spanLength: 2,
    whiteCanopy: true,
  });
  const [workLightEnabled, setWorkLightEnabled] = useState<boolean>(true);
  const [smartSnapEnabled, setSmartSnapEnabled] = useState<boolean>(true);
  const [ledMediaState, setLedMediaState] = useState<LedMediaState>({
    kind: 'none',
    name: '',
    useMedia: false,
    error: null,
  });

  const [buildRotY, setBuildRotY] = useState<number>(0);
  const [eraserMode, setEraserMode] = useState<boolean>(false);
  const [selectMode, setSelectMode] = useState<boolean>(false);
  const [selectedBlockIds, setSelectedBlockIds] = useState<string[]>([]);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [activeCamPreset, setActiveCamPreset] = useState<CameraPresetId>('front');
  const [cameraPresetRequest, setCameraPresetRequest] = useState<{
    id: CameraPresetId;
    seq: number;
  } | null>(null);

  // Lights OFF by default (masterPower: false = Blackout until user activates POWER ON)
  const [consoleState, setConsoleState] = useState<ConsoleState>({
    masterPower: false,
    laserPattern: 'fan',
    movementPreset: 'sweep',
    masterDimmer: 0.9,
    bpm: 128,
    bloomStrength: 1.15,
    colorPalette: 'cyan',
    customColor: '#00f0ff',
    ivlCurtainTilt: 0.15,
    logoLasText: 'BEYOND3D',
    laserGroups: {},
  });

  const [audioStatus, setAudioStatus] = useState<AudioStatus>({
    source: 'none',
    isPlaying: false,
    trackName: '',
    error: null,
  });

  const [audioMetrics, setAudioMetrics] = useState<AudioMetrics>({
    bass: 0,
    mid: 0,
    high: 0,
    energy: 0,
    beatPulse: 0,
  });

  const audioEngine = useMemo(() => new AudioEngine(), []);
  const ledMediaManager = useMemo(() => new LedMediaManager(), []);
  const blockSeqRef = useRef(1);
  const statusTimerRef = useRef<number | null>(null);

  // Keep screen awake during active sessions (critical for mobile Stage Display & Controller)
  useWakeLock(true);

  // Dual-Screen PeerJS remote sync state
  const [dualRole, setDualRole] = useState<DualScreenRole>('none');
  const [dualStatus, setDualStatus] = useState<DualConnectionStatus>('idle');
  const [dualRoomCode, setDualRoomCode] = useState<string>('');
  const [dualError, setDualError] = useState<string | null>(null);
  const [dualModalOpen, setDualModalOpen] = useState<boolean>(false);
  const [badgeFaded, setBadgeFaded] = useState<boolean>(false);
  const [isPackagingZip, setIsPackagingZip] = useState<boolean>(false);

  const remoteAudioRef = useRef<{ metrics: AudioMetrics; receivedAt: number } | null>(null);
  const blocksRef = useRef(blocks);
  const consoleStateRef = useRef(consoleState);
  const ledConfigRef = useRef(ledConfig);
  const dualRoleRef = useRef(dualRole);
  const dualStatusRef = useRef(dualStatus);

  blocksRef.current = blocks;
  consoleStateRef.current = consoleState;
  ledConfigRef.current = ledConfig;
  dualRoleRef.current = dualRole;
  dualStatusRef.current = dualStatus;

  const peerManagerRef = useRef<DualScreenPeerManager | null>(null);
  if (!peerManagerRef.current) {
    peerManagerRef.current = new DualScreenPeerManager({
      onStatusChange: () => {},
      onMessage: () => {},
      onPeerConnected: () => {},
      onPeerDisconnected: () => {},
    });
  }

  const flashStatus = useCallback((msg: string) => {
    setStatusMessage(msg);
    if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
    statusTimerRef.current = window.setTimeout(() => setStatusMessage(null), 2400);
  }, []);

  useEffect(() => {
    audioEngine.setBpm(consoleState.bpm);
  }, [audioEngine, consoleState.bpm]);

  useEffect(() => {
    const manager = peerManagerRef.current!;
    manager.updateCallbacks({
      onStatusChange: (status, roomCode, error) => {
        setDualRole(manager.getRole());
        setDualStatus(status);
        setDualRoomCode(roomCode);
        setDualError(error);
      },
      onPeerConnected: () => {
        const role = manager.getRole();
        setDualModalOpen(false);
        if (role === 'controller') {
          setMode('console');
          if (blocksRef.current.length > 0) {
            manager.send({
              type: 'SYNC_STATE',
              blocks: blocksRef.current,
              consoleState: consoleStateRef.current,
              ledConfig: ledConfigRef.current,
            });
          } else {
            manager.send({
              type: 'SYNC_STATE',
              consoleState: consoleStateRef.current,
              ledConfig: ledConfigRef.current,
            });
            manager.send({ type: 'REQUEST_STATE' });
          }
          flashStatus('Linked to Stage Display');
        } else if (role === 'display') {
          flashStatus('Controller linked');
        }
      },
      onPeerDisconnected: () => {
        remoteAudioRef.current = null;
      },
      onMessage: (msg: DualSyncMessage) => {
        switch (msg.type) {
          case 'SYNC_STATE': {
            if (Array.isArray(msg.blocks)) {
              setBlocks(msg.blocks);
            }
            setConsoleState(msg.consoleState);
            setLedConfig(msg.ledConfig);
            break;
          }
          case 'REQUEST_STATE': {
            manager.send({
              type: 'SYNC_STATE',
              blocks: blocksRef.current,
              consoleState: consoleStateRef.current,
              ledConfig: ledConfigRef.current,
            });
            break;
          }
          case 'CONSOLE_PATCH': {
            setConsoleState((prev) => ({ ...prev, ...msg.patch }));
            break;
          }
          case 'LASER_GROUP_PATCH': {
            setConsoleState((prev) => {
              const existing: LaserGroupOverride = prev.laserGroups[msg.modelId] ?? {
                enabled: true,
                colorPalette: 'inherit',
                customColor: '#00f0ff',
                pattern: 'inherit',
              };
              return {
                ...prev,
                laserGroups: {
                  ...prev.laserGroups,
                  [msg.modelId]: { ...existing, ...msg.patch },
                },
              };
            });
            break;
          }
          case 'LED_CONFIG_PATCH': {
            setLedConfig((prev) => ({ ...prev, ...msg.patch }));
            if (msg.patch.useMedia !== undefined) {
              setLedMediaState((prev) => ({ ...prev, useMedia: msg.patch.useMedia! }));
            }
            break;
          }
          case 'AUDIO_METRICS': {
            remoteAudioRef.current = {
              metrics: msg.metrics,
              receivedAt: performance.now(),
            };
            break;
          }
          case 'LED_MEDIA_FILE': {
            const file = new File([msg.data], msg.name, { type: msg.mimeType });
            void ledMediaManager
              .loadMediaFile(file)
              .then((res) => {
                setLedConfig((prev) => ({ ...prev, useMedia: true }));
                setLedMediaState({
                  kind: res.kind,
                  name: res.name,
                  useMedia: true,
                  error: null,
                });
              })
              .catch(() => {
                // ignore malformed remote media
              });
            break;
          }
        }
      },
    });
  }, [flashStatus, ledMediaManager]);

  // Auto-fade the Stage Display Room Code badge 5s after connecting
  useEffect(() => {
    if (dualRole === 'display' && dualStatus === 'connected') {
      setBadgeFaded(false);
      const timer = window.setTimeout(() => setBadgeFaded(true), 5000);
      return () => window.clearTimeout(timer);
    }
    setBadgeFaded(false);
    return undefined;
  }, [dualRole, dualStatus]);

  // Lightweight audio analysis & streaming loop while Controller pauses heavy 3D rendering
  useEffect(() => {
    if (dualRole !== 'controller' || dualStatus !== 'connected' || !audioStatus.isPlaying) {
      return undefined;
    }

    let rafId = 0;
    let lastTime = performance.now();
    let lastSend = 0;
    let lastUiUpdate = 0;

    const step = (now: number) => {
      const delta = Math.min((now - lastTime) / 1000, 0.1);
      lastTime = now;
      const metrics = audioEngine.getMetrics(delta);

      if (now - lastSend >= 33) {
        lastSend = now;
        peerManagerRef.current?.send({
          type: 'AUDIO_METRICS',
          metrics,
          source: audioStatus.source,
          isPlaying: audioStatus.isPlaying,
          trackName: audioStatus.trackName,
        });
      }

      if (now - lastUiUpdate >= 50) {
        lastUiUpdate = now;
        setAudioMetrics(metrics);
      }

      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [dualRole, dualStatus, audioStatus.isPlaying, audioStatus.source, audioStatus.trackName, audioEngine]);

  useEffect(() => {
    return () => {
      if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
      peerManagerRef.current?.disconnect();
      audioEngine.dispose();
      ledMediaManager.dispose();
    };
  }, [audioEngine, ledMediaManager]);

  // Keep selectedBlockIds synchronized with existing blocks (e.g., after Undo/Redo)
  useEffect(() => {
    const existing = new Set(blocks.map((b) => b.id));
    setSelectedBlockIds((prev) => {
      const next = prev.filter((id) => existing.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [blocks]);

  const handleChangeMode = useCallback((nextMode: AppMode) => {
    setMode(nextMode);
    if (nextMode === 'console') {
      setEraserMode(false);
      setSelectMode(false);
    }
  }, []);

  const sendToDisplayIfController = useCallback((msg: DualSyncMessage) => {
    if (dualRoleRef.current === 'controller' && dualStatusRef.current === 'connected') {
      peerManagerRef.current?.send(msg);
    }
  }, []);

  const handleTogglePower = useCallback(() => {
    setConsoleState((prev) => {
      const nextPower = !prev.masterPower;
      sendToDisplayIfController({
        type: 'CONSOLE_PATCH',
        patch: { masterPower: nextPower },
      });
      return {
        ...prev,
        masterPower: nextPower,
      };
    });
  }, [sendToDisplayIfController]);

  const handleSelectCameraPreset = useCallback((id: CameraPresetId) => {
    setActiveCamPreset(id);
    setCameraPresetRequest((prev) => ({ id, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handleChangeConsole = useCallback(
    (patch: Partial<ConsoleState>) => {
      setConsoleState((prev) => ({ ...prev, ...patch }));
      sendToDisplayIfController({ type: 'CONSOLE_PATCH', patch });
    },
    [sendToDisplayIfController]
  );

  const handleUpdateLaserGroup = useCallback(
    (modelId: ProLaserModelId, patch: Partial<LaserGroupOverride>) => {
      setConsoleState((prev) => {
        const existing: LaserGroupOverride = prev.laserGroups[modelId] ?? {
          enabled: true,
          colorPalette: 'inherit',
          customColor: '#00f0ff',
          pattern: 'inherit',
        };
        return {
          ...prev,
          laserGroups: {
            ...prev.laserGroups,
            [modelId]: { ...existing, ...patch },
          },
        };
      });
      sendToDisplayIfController({ type: 'LASER_GROUP_PATCH', modelId, patch });
    },
    [sendToDisplayIfController]
  );

  const handleChangeStageConfig = useCallback((patch: Partial<StageBlockConfig>) => {
    setStageConfig((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleChangeLedConfig = useCallback(
    (patch: Partial<LedWallConfig>) => {
      setLedConfig((prev) => ({ ...prev, ...patch }));
      if (patch.useMedia !== undefined) {
        setLedMediaState((prev) => ({ ...prev, useMedia: patch.useMedia! }));
      }
      sendToDisplayIfController({ type: 'LED_CONFIG_PATCH', patch });
    },
    [sendToDisplayIfController]
  );

  const handleUploadLedMedia = useCallback(
    async (file: File) => {
      try {
        const res = await ledMediaManager.loadMediaFile(file);
        setLedConfig((prev) => ({ ...prev, useMedia: true }));
        setLedMediaState({
          kind: res.kind,
          name: res.name,
          useMedia: true,
          error: null,
        });
        if (
          dualRoleRef.current === 'controller' &&
          dualStatusRef.current === 'connected' &&
          file.size <= 18 * 1024 * 1024
        ) {
          const buffer = await file.arrayBuffer();
          peerManagerRef.current?.send({
            type: 'LED_MEDIA_FILE',
            name: file.name,
            mimeType: file.type || (res.kind === 'video' ? 'video/mp4' : 'image/png'),
            data: buffer,
          });
        }
        flashStatus(`Loaded ${res.kind}: ${res.name.slice(0, 18)}`);
      } catch (err) {
        setLedMediaState((prev) => ({
          ...prev,
          error: err instanceof Error ? err.message : 'Media load failed.',
        }));
      }
    },
    [ledMediaManager, flashStatus]
  );

  const handleChangeTrussConfig = useCallback((patch: Partial<TrussConfig>) => {
    setTrussConfig((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleToggleWorkLight = useCallback(() => {
    setWorkLightEnabled((v) => !v);
  }, []);

  const handleToggleSmartSnap = useCallback(() => {
    setSmartSnapEnabled((v) => !v);
  }, []);

  const commitBlocks = useCallback((updater: (prev: VoxelBlock[]) => VoxelBlock[] | null) => {
    setBlocks((prev) => {
      const next = updater(prev);
      if (!next || next === prev) return prev;
      setUndoStack((u) => [...u.slice(-49), prev]);
      setRedoStack([]);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((u) => {
      if (u.length === 0) return u;
      const previous = u[u.length - 1];
      setBlocks((curr) => {
        setRedoStack((r) => [...r.slice(-49), curr]);
        return previous;
      });
      return u.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const restored = r[r.length - 1];
      setBlocks((curr) => {
        setUndoStack((u) => [...u.slice(-49), curr]);
        return restored;
      });
      return r.slice(0, -1);
    });
  }, []);

  const handleToggleSelectBlock = useCallback((id: string) => {
    setSelectedBlockIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }, []);

  const handleSelectAll = useCallback(() => {
    setSelectedBlockIds(blocks.map((b) => b.id));
  }, [blocks]);

  const handleDeselectAll = useCallback(() => {
    setSelectedBlockIds([]);
  }, []);

  const handleNudgeGroup = useCallback(
    (dx: number, dy: number, dz: number) => {
      if (selectedBlockIds.length === 0) return;
      const selSet = new Set(selectedBlockIds);
      commitBlocks((prev) => {
        const selected = prev.filter((b) => selSet.has(b.id));
        if (selected.length === 0) return null;

        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (const b of selected) {
          if (b.gx < minX) minX = b.gx;
          if (b.gx > maxX) maxX = b.gx;
          if (b.gy < minY) minY = b.gy;
          if (b.gy > maxY) maxY = b.gy;
          if (b.gz < minZ) minZ = b.gz;
          if (b.gz > maxZ) maxZ = b.gz;
        }

        const clampedDx =
          dx < 0 ? Math.max(dx, -19 - minX) : dx > 0 ? Math.min(dx, 19 - maxX) : 0;
        const clampedDy =
          dy < 0 ? Math.max(dy, -minY) : dy > 0 ? Math.min(dy, 24 - maxY) : 0;
        const clampedDz =
          dz < 0 ? Math.max(dz, -19 - minZ) : dz > 0 ? Math.min(dz, 19 - maxZ) : 0;

        if (
          Math.abs(clampedDx) < 1e-5 &&
          Math.abs(clampedDy) < 1e-5 &&
          Math.abs(clampedDz) < 1e-5
        ) {
          return null;
        }

        return prev.map((b) =>
          selSet.has(b.id)
            ? {
                ...b,
                gx: Number((b.gx + clampedDx).toFixed(4)),
                gy: Number((b.gy + clampedDy).toFixed(4)),
                gz: Number((b.gz + clampedDz).toFixed(4)),
              }
            : b
        );
      });
    },
    [commitBlocks, selectedBlockIds]
  );

  const handleRotateGroup90 = useCallback(() => {
    if (selectedBlockIds.length === 0) return;
    const selSet = new Set(selectedBlockIds);
    commitBlocks((prev) => {
      const selected = prev.filter((b) => selSet.has(b.id));
      if (selected.length === 0) return null;

      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const b of selected) {
        if (b.gx < minX) minX = b.gx;
        if (b.gx > maxX) maxX = b.gx;
        if (b.gz < minZ) minZ = b.gz;
        if (b.gz > maxZ) maxZ = b.gz;
      }
      const cx = Math.round(((minX + maxX) / 2) * 2) / 2;
      const cz = Math.round(((minZ + maxZ) / 2) * 2) / 2;

      const rotated = selected.map((b) => {
        const relX = b.gx - cx;
        const relZ = b.gz - cz;
        return {
          ...b,
          gx: Number((cx + relZ).toFixed(4)),
          gz: Number((cz - relX).toFixed(4)),
          rotY: (b.rotY + Math.PI / 2) % (Math.PI * 2),
        };
      });

      let rMinX = Infinity;
      let rMaxX = -Infinity;
      let rMinZ = Infinity;
      let rMaxZ = -Infinity;
      for (const b of rotated) {
        if (b.gx < rMinX) rMinX = b.gx;
        if (b.gx > rMaxX) rMaxX = b.gx;
        if (b.gz < rMinZ) rMinZ = b.gz;
        if (b.gz > rMaxZ) rMaxZ = b.gz;
      }
      const shiftX = rMinX < -19 ? -19 - rMinX : rMaxX > 19 ? 19 - rMaxX : 0;
      const shiftZ = rMinZ < -19 ? -19 - rMinZ : rMaxZ > 19 ? 19 - rMaxZ : 0;
      const byId = new Map(
        rotated.map((b) => [
          b.id,
          {
            ...b,
            gx: Number((b.gx + shiftX).toFixed(4)),
            gz: Number((b.gz + shiftZ).toFixed(4)),
          },
        ])
      );

      return prev.map((b) => byId.get(b.id) ?? b);
    });
    flashStatus(`Rotated ${selectedBlockIds.length} item${selectedBlockIds.length > 1 ? 's' : ''} 90°`);
  }, [commitBlocks, selectedBlockIds, flashStatus]);

  const handleDuplicateGroup = useCallback(() => {
    if (selectedBlockIds.length === 0) return;
    const selSet = new Set(selectedBlockIds);
    const createdIds: string[] = [];

    commitBlocks((prev) => {
      const selected = prev.filter((b) => selSet.has(b.id));
      if (selected.length === 0) return null;

      let maxX = -Infinity;
      let minX = Infinity;
      for (const b of selected) {
        if (b.gx > maxX) maxX = b.gx;
        if (b.gx < minX) minX = b.gx;
      }
      const offX = maxX + 1 <= 19 ? 1 : minX - 1 >= -19 ? -1 : 0;
      const offZ = offX === 0 ? 1 : 0;

      const clones = selected.map((b) => {
        const newId = `vb-${++blockSeqRef.current}-${Date.now().toString(36)}`;
        createdIds.push(newId);
        return {
          ...b,
          id: newId,
          gx: Number((b.gx + offX).toFixed(4)),
          gz: Number((b.gz + offZ).toFixed(4)),
        };
      });

      return [...prev, ...clones];
    });

    if (createdIds.length > 0) {
      setSelectedBlockIds(createdIds);
      flashStatus(`Duplicated ${createdIds.length} item${createdIds.length > 1 ? 's' : ''}`);
    }
  }, [commitBlocks, selectedBlockIds, flashStatus]);

  const handleDeleteSelected = useCallback(() => {
    if (selectedBlockIds.length === 0) return;
    const count = selectedBlockIds.length;
    const selSet = new Set(selectedBlockIds);
    commitBlocks((prev) => {
      const filtered = prev.filter((b) => !selSet.has(b.id));
      return filtered.length === prev.length ? null : filtered;
    });
    setSelectedBlockIds([]);
    flashStatus(`Deleted ${count} item${count > 1 ? 's' : ''}`);
  }, [commitBlocks, selectedBlockIds, flashStatus]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (mode !== 'builder') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault();
        handleRedo();
      } else if (e.key === 'Escape' && selectedBlockIds.length > 0) {
        setSelectedBlockIds([]);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedBlockIds.length > 0) {
        e.preventDefault();
        handleDeleteSelected();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, handleUndo, handleRedo, selectedBlockIds.length, handleDeleteSelected]);

  const handlePlaceBlock = useCallback(
    (gx: number, gy: number, gz: number) => {
      commitBlocks((prev) => {
        const occupied = prev.some(
          (b) =>
            Math.abs(b.gx - gx) < 0.08 &&
            Math.abs(b.gy - gy) < 0.08 &&
            Math.abs(b.gz - gz) < 0.08
        );
        if (occupied) return null;
        const id = `vb-${++blockSeqRef.current}-${Date.now().toString(36)}`;
        const nextBlock: VoxelBlock = {
          id,
          type: selectedBlockType,
          gx,
          gy,
          gz,
          rotY: buildRotY,
          ...(selectedBlockType === 'stage_block'
            ? {
                shape: stageConfig.shape,
                scaleW: stageConfig.scaleW,
                scaleH: stageConfig.scaleH,
              }
            : {}),
          ...(selectedBlockType === 'led_wall'
            ? {
                ledW: ledConfig.width,
                ledH: ledConfig.height,
              }
            : {}),
          ...(selectedBlockType === 'truss_horizontal'
            ? {
                trussLen: trussConfig.spanLength,
              }
            : {}),
          ...(selectedBlockType === 'truss_gable'
            ? {
                whiteCanopy: trussConfig.whiteCanopy,
              }
            : {}),
        };
        return [...prev, nextBlock];
      });
    },
    [commitBlocks, selectedBlockType, buildRotY, stageConfig, ledConfig, trussConfig]
  );

  const handleDeleteBlock = useCallback(
    (id: string) => {
      commitBlocks((prev) => {
        const filtered = prev.filter((b) => b.id !== id);
        return filtered.length === prev.length ? null : filtered;
      });
    },
    [commitBlocks]
  );

  const handleSelectBlockType = useCallback((type: BlockType) => {
    setSelectedBlockType(type);
    setEraserMode(false);
    setSelectMode(false);
  }, []);

  const handleRotate90 = useCallback(() => {
    setBuildRotY((prev) => (prev + Math.PI / 2) % (Math.PI * 2));
  }, []);

  const handleToggleEraser = useCallback(() => {
    setEraserMode((v) => {
      const next = !v;
      if (next) setSelectMode(false);
      return next;
    });
  }, []);

  const handleToggleSelectMode = useCallback(() => {
    setSelectMode((v) => {
      const next = !v;
      if (next) setEraserMode(false);
      return next;
    });
  }, []);

  const handleClearAll = useCallback(() => {
    commitBlocks((prev) => (prev.length === 0 ? null : []));
    setEraserMode(false);
    setSelectMode(false);
    setSelectedBlockIds([]);
    flashStatus('Cleared venue');
  }, [commitBlocks, flashStatus]);

  const handleSaveStage = useCallback(() => {
    try {
      localStorage.setItem(STAGE_STORAGE_KEY, JSON.stringify(blocks));
      flashStatus(`Saved ${blocks.length} items`);
    } catch {
      flashStatus('Save failed');
    }
  }, [blocks, flashStatus]);

  const handleLoadStage = useCallback(() => {
    try {
      const raw = localStorage.getItem(STAGE_STORAGE_KEY);
      if (!raw) {
        flashStatus('No saved stage found');
        return;
      }
      const parsed = JSON.parse(raw) as VoxelBlock[];
      if (Array.isArray(parsed)) {
        commitBlocks(() => parsed);
        setEraserMode(false);
        flashStatus(`Loaded ${parsed.length} items`);
      }
    } catch {
      flashStatus('Load failed');
    }
  }, [commitBlocks, flashStatus]);

  const handleUploadAudioFile = useCallback(
    async (file: File) => {
      try {
        const name = await audioEngine.loadAudioFile(file);
        setAudioStatus({
          source: 'file',
          isPlaying: true,
          trackName: name,
          error: null,
        });
      } catch (err) {
        setAudioStatus((prev) => ({
          ...prev,
          error: err instanceof Error ? err.message : 'Could not decode audio file.',
        }));
      }
    },
    [audioEngine]
  );

  const handleStartMic = useCallback(async () => {
    try {
      await audioEngine.startMicrophone();
      setAudioStatus({
        source: 'mic',
        isPlaying: true,
        trackName: 'Live Mic',
        error: null,
      });
    } catch (err) {
      setAudioStatus((prev) => ({
        ...prev,
        error:
          err instanceof Error
            ? err.message
            : 'Microphone access denied or unavailable.',
      }));
    }
  }, [audioEngine]);

  const handleStartSynth = useCallback(() => {
    audioEngine.startSynthBeat(consoleState.bpm);
    setAudioStatus({
      source: 'synth',
      isPlaying: true,
      trackName: 'Synth Beat',
      error: null,
    });
  }, [audioEngine, consoleState.bpm]);

  const handleTogglePlayPause = useCallback(() => {
    const playing = audioEngine.togglePlayPause();
    setAudioStatus((prev) => ({
      ...prev,
      source: audioEngine.getSource(),
      isPlaying: playing,
      trackName: audioEngine.getTrackName(),
    }));
    if (!playing) {
      sendToDisplayIfController({
        type: 'AUDIO_METRICS',
        metrics: { bass: 0, mid: 0, high: 0, energy: 0, beatPulse: 0 },
        source: audioEngine.getSource(),
        isPlaying: false,
        trackName: audioEngine.getTrackName(),
      });
    }
  }, [audioEngine, sendToDisplayIfController]);

  const handleStopAudio = useCallback(() => {
    audioEngine.stopAll();
    const zero: AudioMetrics = { bass: 0, mid: 0, high: 0, energy: 0, beatPulse: 0 };
    setAudioMetrics(zero);
    setAudioStatus({
      source: 'none',
      isPlaying: false,
      trackName: '',
      error: null,
    });
    sendToDisplayIfController({
      type: 'AUDIO_METRICS',
      metrics: zero,
      source: 'none',
      isPlaying: false,
      trackName: '',
    });
  }, [audioEngine, sendToDisplayIfController]);

  const handleStartDisplayHost = useCallback(() => {
    setDualModalOpen(false);
    setMode('console');
    peerManagerRef.current?.startDisplayHost();
  }, []);

  const handleConnectController = useCallback((code: string) => {
    peerManagerRef.current?.connectToDisplay(code);
  }, []);

  const handleDisconnectDual = useCallback(() => {
    peerManagerRef.current?.disconnect();
    remoteAudioRef.current = null;
    setDualModalOpen(false);
  }, []);

  const handleResyncStage = useCallback(() => {
    if (dualRoleRef.current === 'controller' && dualStatusRef.current === 'connected') {
      if (blocksRef.current.length > 0) {
        peerManagerRef.current?.send({
          type: 'SYNC_STATE',
          blocks: blocksRef.current,
          consoleState: consoleStateRef.current,
          ledConfig: ledConfigRef.current,
        });
        flashStatus('Stage synced to Display');
      } else {
        peerManagerRef.current?.send({ type: 'REQUEST_STATE' });
        flashStatus('Requested stage from Display');
      }
    }
  }, [flashStatus]);

  const handleDownloadSingleHtml = useCallback(() => {
    const link = document.createElement('a');
    link.href = '/concert-stage-visualizer.html';
    link.download = 'concert-stage-visualizer.html';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, []);

  const handleDownloadSourceZip = useCallback(async () => {
    if (isPackagingZip) return;
    setIsPackagingZip(true);
    try {
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
      const { fileCount } = await exportProjectSourceZip();
      flashStatus(`Downloaded beyond3d-stage-app.zip (${fileCount} files)`);
    } catch (err) {
      flashStatus(err instanceof Error ? err.message : 'ZIP export failed');
    } finally {
      window.setTimeout(() => setIsPackagingZip(false), 600);
    }
  }, [isPackagingZip, flashStatus]);

  const isDisplayMode = dualRole === 'display';
  const isControllerLinked = dualRole === 'controller' && dualStatus === 'connected';

  return (
    <div className="w-screen h-dvh flex flex-col bg-black text-slate-100 overflow-hidden">
      {!isDisplayMode && !isControllerLinked && (
        <TopBar
          mode={mode}
          masterPower={consoleState.masterPower}
          onTogglePower={handleTogglePower}
          onChangeMode={handleChangeMode}
          audioStatus={audioStatus}
          audioMetrics={audioMetrics}
          dualRole={dualRole}
          dualStatus={dualStatus}
          dualRoomCode={dualRoomCode}
          onOpenDualScreen={() => setDualModalOpen(true)}
          onUploadAudioFile={handleUploadAudioFile}
          onStartMic={handleStartMic}
          onStartSynth={handleStartSynth}
          onTogglePlayPause={handleTogglePlayPause}
          onStopAudio={handleStopAudio}
          onDownloadSingleHtml={handleDownloadSingleHtml}
          isPackagingZip={isPackagingZip}
          onDownloadSourceZip={handleDownloadSourceZip}
        />
      )}

      {isControllerLinked ? (
        /* REMOTE CONTROLLER FULL-SCREEN MODE (3D rendering paused to save battery) */
        <main className="relative flex-1 min-h-0 flex flex-col justify-between bg-[#05070c] overflow-y-auto console-scroll">
          <header className="safe-area-header min-h-13 py-2 bg-[#080b12] border-b border-white/10 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2">
              <Sliders className="w-4 h-4 text-amber-400" />
              <span className="font-display text-sm font-bold tracking-wider text-white">
                BEYOND<span className="text-cyan-400">3D</span> REMOTE
              </span>
              <span className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/50 text-[10px] font-mono-tabular font-semibold text-emerald-300 flex items-center gap-1">
                <Wifi className="w-3 h-3" />
                ROOM {dualRoomCode}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleTogglePower}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold tracking-wider border cursor-pointer ${
                  consoleState.masterPower
                    ? 'bg-emerald-500 border-emerald-300 text-slate-950 shadow-[0_0_16px_rgba(16,185,129,0.4)]'
                    : 'bg-[#171115] border-rose-500/50 text-rose-300'
                }`}
              >
                {consoleState.masterPower ? (
                  <Zap className="w-3.5 h-3.5 fill-current" />
                ) : (
                  <Power className="w-3.5 h-3.5" />
                )}
                <span>{consoleState.masterPower ? 'POWER ON' : 'BLACKOUT'}</span>
              </button>

              <button
                type="button"
                onClick={handleResyncStage}
                title="Sync built 3D stage with Stage Display"
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/8 hover:bg-white/15 border border-white/15 text-xs font-semibold text-slate-200 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5 text-cyan-300" />
                <span className="hidden sm:inline">Resync</span>
              </button>

              <button
                type="button"
                onClick={handleDisconnectDual}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/45 text-xs font-semibold text-rose-200 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Disconnect</span>
              </button>
            </div>
          </header>

          <div className="flex-1 flex flex-col items-center justify-center py-3">
            <div className="mb-2 px-3 py-1 rounded-md bg-white/5 border border-white/10 text-[11px] text-slate-300 text-center">
              3D viewport paused on controller for zero latency &amp; battery savings · Live synced to Room {dualRoomCode}
            </div>

            <LiveConsoleDeck
              fullScreenController
              blocks={blocks}
              consoleState={consoleState}
              audioStatus={audioStatus}
              audioMetrics={audioMetrics}
              ledConfig={ledConfig}
              ledMediaState={ledMediaState}
              onChangeConsole={handleChangeConsole}
              onUpdateLaserGroup={handleUpdateLaserGroup}
              onTogglePower={handleTogglePower}
              onChangeLedConfig={handleChangeLedConfig}
              onUploadLedMedia={handleUploadLedMedia}
              onUploadAudioFile={handleUploadAudioFile}
              onStartMic={handleStartMic}
              onStartSynth={handleStartSynth}
              onTogglePlayPause={handleTogglePlayPause}
              onStopAudio={handleStopAudio}
            />
          </div>

          {statusMessage && (
            <div className="fixed top-16 left-1/2 -translate-x-1/2 z-40 px-3 py-1 rounded-md bg-black/80 border border-cyan-400/40 text-xs text-cyan-200">
              {statusMessage}
            </div>
          )}

          {/* Keep StageCanvas mounted & paused so WebGL state stays intact on disconnect */}
          <div className="hidden" aria-hidden="true">
            <StageCanvas
              paused
              mode={mode}
              blocks={blocks}
              selectedBlockType={selectedBlockType}
              stageConfig={stageConfig}
              ledConfig={ledConfig}
              trussConfig={trussConfig}
              workLightEnabled={workLightEnabled}
              smartSnapEnabled={smartSnapEnabled}
              buildRotY={buildRotY}
              eraserMode={eraserMode}
              selectMode={selectMode}
              selectedBlockIds={selectedBlockIds}
              consoleState={consoleState}
              cameraPresetRequest={cameraPresetRequest}
              audioEngine={audioEngine}
              ledMediaManager={ledMediaManager}
              remoteAudioRef={remoteAudioRef}
              onPlaceBlock={handlePlaceBlock}
              onDeleteBlock={handleDeleteBlock}
              onToggleSelectBlock={handleToggleSelectBlock}
              onAudioMetricsFrame={setAudioMetrics}
            />
          </div>
        </main>
      ) : (
        /* STANDARD WORKSPACE OR PURE STAGE DISPLAY */
        <main className="relative flex-1 min-h-0 overflow-hidden bg-black">
          <StageCanvas
            displayPureMode={isDisplayMode}
            mode={isDisplayMode ? 'console' : mode}
            blocks={blocks}
            selectedBlockType={selectedBlockType}
            stageConfig={stageConfig}
            ledConfig={ledConfig}
            trussConfig={trussConfig}
            workLightEnabled={isDisplayMode ? false : workLightEnabled}
            smartSnapEnabled={smartSnapEnabled}
            buildRotY={buildRotY}
            eraserMode={eraserMode}
            selectMode={selectMode}
            selectedBlockIds={selectedBlockIds}
            consoleState={consoleState}
            cameraPresetRequest={cameraPresetRequest}
            audioEngine={audioEngine}
            ledMediaManager={ledMediaManager}
            remoteAudioRef={remoteAudioRef}
            onPlaceBlock={handlePlaceBlock}
            onDeleteBlock={handleDeleteBlock}
            onToggleSelectBlock={handleToggleSelectBlock}
            onAudioMetricsFrame={setAudioMetrics}
          />

          {isDisplayMode ? (
            /* PURE STAGE DISPLAY OVERLAY (Auto-fading Room Code badge + tiny subtle Exit) */
            <div className="fixed safe-area-top-right z-30 flex items-center gap-1.5 pointer-events-auto">
              <div
                className={`px-2.5 py-1 rounded-lg bg-black/70 backdrop-blur-md border border-cyan-400/40 text-[11px] font-mono-tabular text-cyan-200 shadow-lg transition-opacity duration-700 ${
                  badgeFaded ? 'opacity-0 pointer-events-none' : 'opacity-100'
                }`}
              >
                ROOM <span className="font-bold text-white tracking-widest">{dualRoomCode || '----'}</span>
                <span className="ml-1.5 text-[10px] text-slate-300">
                  {dualStatus === 'connected' ? '· Linked' : '· Waiting'}
                </span>
              </div>

              <button
                type="button"
                onClick={handleDisconnectDual}
                title="Exit Stage Display Mode"
                className={`px-2 py-1 rounded-lg bg-black/50 hover:bg-black/85 border border-white/15 text-[10px] font-semibold text-slate-300 hover:text-white transition-opacity duration-300 cursor-pointer ${
                  badgeFaded ? 'opacity-35 hover:opacity-100' : 'opacity-90'
                }`}
              >
                Exit
              </button>
            </div>
          ) : (
            <>
              <CameraBar
                activePreset={activeCamPreset}
                onSelectPreset={handleSelectCameraPreset}
              />

              {mode === 'builder' && (
                <BuilderOverlay
                  selectedBlockType={selectedBlockType}
                  stageConfig={stageConfig}
                  ledConfig={ledConfig}
                  trussConfig={trussConfig}
                  workLightEnabled={workLightEnabled}
                  smartSnapEnabled={smartSnapEnabled}
                  masterPower={consoleState.masterPower}
                  ledMediaState={ledMediaState}
                  buildRotY={buildRotY}
                  eraserMode={eraserMode}
                  selectMode={selectMode}
                  selectedCount={selectedBlockIds.length}
                  blockCount={blocks.length}
                  canUndo={undoStack.length > 0}
                  canRedo={redoStack.length > 0}
                  statusMessage={statusMessage}
                  onSelectBlockType={handleSelectBlockType}
                  onChangeStageConfig={handleChangeStageConfig}
                  onChangeLedConfig={handleChangeLedConfig}
                  onChangeTrussConfig={handleChangeTrussConfig}
                  onToggleWorkLight={handleToggleWorkLight}
                  onToggleSmartSnap={handleToggleSmartSnap}
                  onUploadLedMedia={handleUploadLedMedia}
                  onRotate90={handleRotate90}
                  onUndo={handleUndo}
                  onRedo={handleRedo}
                  onToggleEraser={handleToggleEraser}
                  onToggleSelectMode={handleToggleSelectMode}
                  onSelectAll={handleSelectAll}
                  onDeselectAll={handleDeselectAll}
                  onNudgeGroup={handleNudgeGroup}
                  onRotateGroup90={handleRotateGroup90}
                  onDuplicateGroup={handleDuplicateGroup}
                  onDeleteSelected={handleDeleteSelected}
                  onClearAll={handleClearAll}
                  onSaveStage={handleSaveStage}
                  onLoadStage={handleLoadStage}
                />
              )}

              {mode === 'console' && (
                <LiveConsoleDeck
                  blocks={blocks}
                  consoleState={consoleState}
                  audioStatus={audioStatus}
                  audioMetrics={audioMetrics}
                  ledConfig={ledConfig}
                  ledMediaState={ledMediaState}
                  onChangeConsole={handleChangeConsole}
                  onUpdateLaserGroup={handleUpdateLaserGroup}
                  onTogglePower={handleTogglePower}
                  onChangeLedConfig={handleChangeLedConfig}
                  onUploadLedMedia={handleUploadLedMedia}
                  onUploadAudioFile={handleUploadAudioFile}
                  onStartMic={handleStartMic}
                  onStartSynth={handleStartSynth}
                  onTogglePlayPause={handleTogglePlayPause}
                  onStopAudio={handleStopAudio}
                />
              )}
            </>
          )}
        </main>
      )}

      <DualScreenModal
        open={dualModalOpen}
        role={dualRole}
        status={dualStatus}
        roomCode={dualRoomCode}
        error={dualError}
        onClose={() => setDualModalOpen(false)}
        onStartDisplay={handleStartDisplayHost}
        onConnectController={handleConnectController}
        onDisconnect={handleDisconnectDual}
      />
    </div>
  );
}
