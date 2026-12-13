import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { signInWithEmailAndPassword, signInWithPopup, signOut } from 'firebase/auth';
import {
  Camera,
  CheckCircle2,
  Cpu,
  Eye,
  ImagePlus,
  RefreshCw,
  ScanFace,
  Settings2,
  ShieldAlert,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { auth, formatAuthError, googleProvider } from '../firebase';
import { accessLog } from '../services/accessLog';
import {
  deletePersonCloud,
  findPersonByCardCloud,
  makePersonDocId,
  renamePersonCloud,
  setPersonBlockedCloud,
  syncKioskWithCloud,
  uploadLogCloud,
  upsertPersonCloud,
} from '../services/cloudSync';
import {
  averageDescriptors,
  BLINK_WINDOW_MS,
  captureCompressedPhoto,
  detectFacesFromMedia,
  detectLandmarksFromMedia,
  faceSimilarity,
  loadFaceModels,
  MIN_FACE_WIDTH_RATIO,
  RETENTION_DAYS,
  SAMPLES_REQUIRED,
  SIMILARITY_THRESHOLD,
} from '../services/faceEngine';
import { faceStore } from '../services/faceStore';
import { esp32Service } from '../services/relayTrigger';
import type { DetectedFaceBox, KioskStatus } from '../types';
import { Modal } from './Modal';

type AdminModalView =
  | null
  | 'pin'
  | 'menu'
  | 'registerName'
  | 'people'
  | 'personMenu'
  | 'renamePerson'
  | 'confirmDeletePerson'
  | 'logs'
  | 'connect'
  | 'esp32'
  | 'changePin'
  | 'confirmClear'
  | 'firstAccessCard'
  | 'firstAccessConfirm';

interface RegisteringTarget {
  name: string;
  cardNumber: string;
  blocked: boolean;
  existingId?: string;
  isFirstAccess?: boolean;
}

interface FirstAccessCandidate {
  id?: string;
  name: string;
  cardNumber: string;
  blocked: boolean;
  photoDataUrl?: string;
  hasEmbedding: boolean;
}

interface KioskViewProps {
  user: User | null;
  fullscreen?: boolean;
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(label));
    }, ms);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function KioskView({ user, fullscreen = false }: KioskViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [modelsReady, setModelsReady] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');

  const [status, setStatus] = useState<KioskStatus>({
    text: 'Carregando modelo facial...',
    tone: 'neutral',
  });
  const [registeringTarget, setRegisteringTarget] =
    useState<RegisteringTarget | null>(null);
  const [sampleCount, setSampleCount] = useState(0);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // First access states
  const [firstAccessCard, setFirstAccessCard] = useState('');
  const [firstAccessError, setFirstAccessError] = useState('');
  const [firstAccessSearching, setFirstAccessSearching] = useState(false);
  const [firstAccessCandidate, setFirstAccessCandidate] =
    useState<FirstAccessCandidate | null>(null);

  // Admin & sync states
  const [modalView, setModalView] = useState<AdminModalView>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [nameError, setNameError] = useState('');
  const [selectedPerson, setSelectedPerson] = useState<string | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [renameError, setRenameError] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [newPinError, setNewPinError] = useState('');
  const [tabletNumber, setTabletNumber] = useState(() =>
    faceStore.tabletNumber()
  );
  const [tabletNumberInput, setTabletNumberInput] = useState(() =>
    faceStore.tabletNumber()
  );
  const [tabletName, setTabletName] = useState(() => faceStore.tabletName());
  const [tabletLocation, setTabletLocation] = useState(() =>
    faceStore.tabletLocation()
  );
  const [tabletListName, setTabletListName] = useState(() =>
    faceStore.tabletListName()
  );
  const [tabletInput, setTabletInput] = useState(() => faceStore.tabletName());
  const [connectEmail, setConnectEmail] = useState(
    'catraca@dma10facial.com.br'
  );
  const [connectPassword, setConnectPassword] = useState('');
  const [connectError, setConnectError] = useState('');
  const [peopleList, setPeopleList] = useState<string[]>(() => faceStore.names());
  const [localLogs, setLocalLogs] = useState(() => accessLog.recent(100));
  const [lastSyncAt, setLastSyncAt] = useState(() => faceStore.lastSyncAt());
  const [pendingCount, setPendingCount] = useState(
    () => faceStore.pendingUploads().length + accessLog.unsynced().length
  );
  const [syncing, setSyncing] = useState(false);

  // ESP32 relay settings state
  const [esp32Enabled, setEsp32Enabled] = useState(
    () => esp32Service.getConfig().enabled
  );
  const [esp32Url, setEsp32Url] = useState(() => esp32Service.getConfig().url);
  const [esp32Method, setEsp32Method] = useState<'GET' | 'POST'>(
    () => esp32Service.getConfig().method
  );
  const [esp32Testing, setEsp32Testing] = useState(false);
  const [esp32TestMsg, setEsp32TestMsg] = useState('');

  // Mutable refs for real-time recognition loop & camera lifecycle
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeStreamRef = useRef<MediaStream | null>(null);
  const cameraSeqRef = useRef(0);
  const modalOpenRef = useRef(false);
  const syncingRef = useRef(false);
  const initialSyncAttemptedRef = useRef(false);
  const lastStatusRef = useRef<KioskStatus>({
    text: 'Carregando modelo facial...',
    tone: 'neutral',
  });
  const lastEmbedRunRef = useRef(0);
  const registeringRef = useRef<RegisteringTarget | null>(null);
  const pendingPhotoRef = useRef<string | undefined>(undefined);
  const samplesRef = useRef<number[][]>([]);
  const peakEarRef = useRef(0.30);
  const eyesClosedRef = useRef(false);
  const eyesClosedAtRef = useRef(0);
  const blinkAtRef = useRef(0);
  const holdUntilRef = useRef(0);
  const lastRecognizedRef = useRef<{ name: string; score: string; at: number } | null>(null);
  const lastLogAtRef = useRef<Map<string, number>>(new Map());
  const lastRelayAtRef = useRef(0);
  const userRef = useRef<User | null>(user);

  const setStatusSafe = useCallback((next: KioskStatus) => {
    if (
      lastStatusRef.current.text === next.text &&
      lastStatusRef.current.tone === next.tone
    ) {
      return;
    }
    lastStatusRef.current = next;
    setStatus(next);
  }, []);

  const refreshSyncStats = useCallback(() => {
    setPeopleList(faceStore.names());
    setTabletNumber(faceStore.tabletNumber());
    setTabletName(faceStore.tabletName());
    setTabletLocation(faceStore.tabletLocation());
    setTabletListName(faceStore.tabletListName());
    setLastSyncAt(faceStore.lastSyncAt());
    setPendingCount(
      faceStore.pendingUploads().length + accessLog.unsynced().length
    );
  }, []);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    modalOpenRef.current = modalView !== null;
  }, [modalView]);

  useEffect(() => {
    registeringRef.current = registeringTarget;
  }, [registeringTarget]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);

  const handleSyncNow = useCallback(
    async (fullSync = false) => {
      const currentUser = userRef.current;
      if (!currentUser) {
        showToast('Conecte esta catraca ao painel primeiro');
        return;
      }
      if (syncingRef.current) return;
      syncingRef.current = true;
      setSyncing(true);
      try {
        const summary = await syncKioskWithCloud(
          currentUser,
          faceStore.tabletId(),
          faceStore.tabletName(),
          fullSync,
          faceStore.tabletNumber()
        );
        refreshSyncStats();
        setTabletInput(summary.terminalName);
        if (
          faceStore.allWithEmbeddings().length > 0 &&
          (lastStatusRef.current.text === 'Nenhuma pessoa cadastrada' ||
            lastStatusRef.current.text === 'Conecte em Administrar > Nuvem' ||
            lastStatusRef.current.text === 'Nenhuma biometria cadastrada')
        ) {
          setStatusSafe({ text: 'Procurando rostos...', tone: 'neutral' });
        }
        showToast(
          `Atualizado: ${summary.uploadedPeople} cadastro(s) e ${summary.uploadedLogs} acesso(s) enviados, ${summary.downloadedUpdates} baixado(s).`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Erro ao sincronizar';
        showToast(msg);
      } finally {
        syncingRef.current = false;
        setSyncing(false);
      }
    },
    [refreshSyncStats, setStatusSafe, showToast]
  );

  // Automatic full download if local cache is empty when connected
  useEffect(() => {
    if (!user) {
      initialSyncAttemptedRef.current = false;
      return;
    }
    if (
      !initialSyncAttemptedRef.current &&
      (faceStore.lastSyncAt() === 0 || faceStore.all().length === 0)
    ) {
      initialSyncAttemptedRef.current = true;
      void handleSyncNow(true);
    }
  }, [user, handleSyncNow]);

  useEffect(() => {
    if (!toastMsg) return;
    const t = window.setTimeout(() => setToastMsg(null), 3500);
    return () => window.clearTimeout(t);
  }, [toastMsg]);

  // Purge old local logs on startup
  useEffect(() => {
    accessLog.purge(RETENTION_DAYS);
  }, []);

  // Load face-api models from /models
  useEffect(() => {
    let cancelled = false;
    loadFaceModels()
      .then(() => {
        if (!cancelled) {
          setModelsReady(true);
          setStatusSafe({ text: 'Procurando rostos...', tone: 'neutral' });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          setModelError(msg);
          setStatusSafe({ text: `Erro no modelo: ${msg}`, tone: 'red' });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [setStatusSafe]);

  const stopCameraStream = useCallback(() => {
    if (activeStreamRef.current) {
      activeStreamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      activeStreamRef.current = null;
    }
    const video = videoRef.current;
    if (video) {
      if (video.srcObject instanceof MediaStream) {
        video.srcObject.getTracks().forEach((t) => {
          t.onended = null;
          t.stop();
        });
      }
      video.pause();
      video.srcObject = null;
    }
  }, []);

  // Start camera stream (serialized with cameraSeqRef to prevent iPadOS WebKit freeze on remount)
  const startCamera = useCallback(async () => {
    const seq = ++cameraSeqRef.current;
    setCameraError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Navegador sem suporte a camera neste contexto.');
      setCameraActive(false);
      return;
    }

    stopCameraStream();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode,
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });

      if (seq !== cameraSeqRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const video = videoRef.current;
      if (!video) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      activeStreamRef.current = stream;
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (seq === cameraSeqRef.current) {
            setCameraActive(false);
            window.setTimeout(() => {
              if (seq === cameraSeqRef.current) {
                void startCamera();
              }
            }, 350);
          }
        };
      }

      video.srcObject = stream;
      await video.play();
      if (seq !== cameraSeqRef.current) {
        stopCameraStream();
        return;
      }
      setCameraActive(true);
    } catch {
      if (seq !== cameraSeqRef.current) return;
      setCameraActive(false);
      setCameraError(
        'Permissao da camera negada ou nenhuma camera detectada. Voce pode tentar novamente ou testar com uma foto.'
      );
    }
  }, [facingMode, stopCameraStream]);

  useEffect(() => {
    void startCamera();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const video = videoRef.current;
      const track = activeStreamRef.current?.getVideoTracks()[0];
      if (!track || track.readyState === 'ended') {
        void startCamera();
      } else if (video && video.paused) {
        void video.play().catch(() => {
          void startCamera();
        });
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cameraSeqRef.current += 1;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      stopCameraStream();
    };
  }, [startCamera, stopCameraStream]);

  const drawBoxes = useCallback(
    (boxes: DetectedFaceBox[], sourceW: number, sourceH: number) => {
      const canvas = canvasRef.current;
      const video = videoRef.current;
      if (!canvas || !video) return;

      const rect = video.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || sourceW === 0 || sourceH === 0) {
        return;
      }

      if (canvas.width !== Math.round(rect.width) || canvas.height !== Math.round(rect.height)) {
        canvas.width = Math.round(rect.width);
        canvas.height = Math.round(rect.height);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // Compute object-cover transform
      const scale = Math.max(rect.width / sourceW, rect.height / sourceH);
      const renderedW = sourceW * scale;
      const renderedH = sourceH * scale;
      const offsetX = (rect.width - renderedW) / 2;
      const offsetY = (rect.height - renderedH) / 2;

      ctx.strokeStyle = '#22c55e';
      ctx.lineWidth = 3;

      for (const b of boxes) {
        let x = b.x * scale + offsetX;
        const y = b.y * scale + offsetY;
        const w = b.width * scale;
        const h = b.height * scale;

        if (facingMode === 'user') {
          x = rect.width - x - w;
        }
        ctx.strokeRect(x, y, w, h);
      }
    },
    [facingMode]
  );

  const logOnce = useCallback(
    (name: string, event: 'LIBERADO' | 'BLOQUEADO') => {
      const key = `${name}|${event}`;
      const now = performance.now();
      const tablet = faceStore.tabletName();

      if (event === 'LIBERADO' && now - lastRelayAtRef.current > 3_000) {
        const espCfg = esp32Service.getConfig();
        if (espCfg.enabled && espCfg.url) {
          lastRelayAtRef.current = now;
          void esp32Service.trigger(name, tablet, espCfg);
        }
      }

      const last = lastLogAtRef.current.get(key);
      if (last === undefined || now - last > 10_000) {
        const entry = accessLog.add(name, event, tablet, false);
        lastLogAtRef.current.set(key, now);
        refreshSyncStats();

        const currentUser = userRef.current;
        if (currentUser) {
          void uploadLogCloud(currentUser, name, event, tablet, entry.time)
            .then(() => {
              accessLog.markSynced([entry.time]);
              refreshSyncStats();
            })
            .catch((err) => {
              console.error('Erro ao enviar acesso para a nuvem:', err);
            });
        }
      }
    },
    [refreshSyncStats]
  );

  const handleEmbedding = useCallback(
    async (vec: number[]) => {
      const target = registeringRef.current;
      if (target) {
        samplesRef.current.push(vec);
        const count = samplesRef.current.length;
        setSampleCount(count);
        setStatusSafe({
          text: `Cadastrando ${target.name}... ${count}/${SAMPLES_REQUIRED}`,
          tone: 'blue',
        });

        if (count >= SAMPLES_REQUIRED) {
          const finalVec = averageDescriptors(samplesRef.current);
          const videoEl = videoRef.current;
          const capturedPhoto =
            pendingPhotoRef.current ||
            (videoEl && videoEl.readyState >= 2
              ? captureCompressedPhoto(videoEl, facingMode === 'user')
              : undefined);
          pendingPhotoRef.current = undefined;

          const localBlocked = faceStore.isBlocked(target.name) || target.blocked;
          faceStore.save(
            target.name,
            finalVec,
            localBlocked,
            target.cardNumber,
            capturedPhoto,
            true
          );

          const currentUser = userRef.current;
          let syncedImmediately = false;
          if (currentUser) {
            try {
              const existingCloud = target.cardNumber
                ? await findPersonByCardCloud(target.cardNumber, [])
                : null;
              await upsertPersonCloud(
                currentUser,
                target.name,
                finalVec,
                existingCloud ? existingCloud.blocked : localBlocked,
                target.existingId ?? existingCloud?.id,
                target.cardNumber || existingCloud?.cardNumber,
                capturedPhoto
              );
              faceStore.markSynced([target.name]);
              syncedImmediately = true;
            } catch (err) {
              console.error('Salvo localmente para envio no proximo Atualizar:', err);
            }
          }

          refreshSyncStats();
          registeringRef.current = null;
          setRegisteringTarget(null);
          samplesRef.current = [];
          setSampleCount(0);
          holdUntilRef.current = performance.now() + 2500;
          setStatusSafe({
            text: target.isFirstAccess
              ? `1º acesso concluido: ${target.name}`
              : `Cadastrado: ${target.name}`,
            tone: 'green',
          });
          if (target.isFirstAccess) {
            showToast(
              syncedImmediately
                ? 'Foto e biometria enviadas para o painel'
                : 'Foto salva neste tablet (use Atualizar para enviar)'
            );
          }
        }
        return;
      }

      const known = faceStore.allWithEmbeddings();
      if (known.length === 0) {
        lastRecognizedRef.current = null;
        const totalLocal = faceStore.all().length;
        if (totalLocal > 0) {
          setStatusSafe({
            text: 'Nenhuma biometria cadastrada',
            tone: 'neutral',
          });
        } else if (!userRef.current) {
          setStatusSafe({
            text: 'Conecte em Administrar > Nuvem',
            tone: 'neutral',
          });
        } else {
          setStatusSafe({
            text: 'Nenhuma pessoa cadastrada',
            tone: 'neutral',
          });
        }
        return;
      }

      let bestName = '';
      let bestScore = -1;
      for (const person of known) {
        const s = faceSimilarity(vec, person.embedding);
        if (s > bestScore) {
          bestScore = s;
          bestName = person.name;
        }
      }
      const scoreStr = Math.max(0, bestScore).toFixed(2);

      if (bestScore < SIMILARITY_THRESHOLD) {
        lastRecognizedRef.current = null;
        setStatusSafe({ text: `Nao reconhecido (${scoreStr})`, tone: 'red' });
        return;
      }

      if (faceStore.isBlocked(bestName)) {
        lastRecognizedRef.current = null;
        logOnce(bestName, 'BLOQUEADO');
        setStatusSafe({ text: `ACESSO BLOQUEADO: ${bestName}`, tone: 'red' });
        return;
      }

      const now = performance.now();
      lastRecognizedRef.current = { name: bestName, score: scoreStr, at: now };

      const blinkedRecently = now - blinkAtRef.current <= BLINK_WINDOW_MS;
      if (blinkedRecently) {
        logOnce(bestName, 'LIBERADO');
        holdUntilRef.current = now + 2500;
        setStatusSafe({
          text: `LIBERADO: ${bestName} (${scoreStr})`,
          tone: 'green',
        });
        blinkAtRef.current = 0;
      } else if (now >= holdUntilRef.current) {
        setStatusSafe({
          text: `${bestName}: pisque os olhos (${scoreStr})`,
          tone: 'blue',
        });
      }
    },
    [facingMode, logOnce, refreshSyncStats, setStatusSafe, showToast]
  );

  // Real-time fast landmark (blink) + periodic embedding recognition loop via offscreen 2D canvas
  useEffect(() => {
    if (!modelsReady || !cameraActive) return;

    let cancelled = false;
    let rafId = 0;
    let timerId = 0;

    if (!captureCanvasRef.current) {
      captureCanvasRef.current = document.createElement('canvas');
    }

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      if (delayMs > 0) {
        timerId = window.setTimeout(() => {
          if (!cancelled) {
            rafId = window.requestAnimationFrame(() => void tick());
          }
        }, delayMs);
      } else {
        rafId = window.requestAnimationFrame(() => void tick());
      }
    };

    const tick = async () => {
      if (cancelled) return;

      // Pause WebGL face inference while modals or keyboard are open (prevents iPad WebKit freeze)
      if (modalOpenRef.current || document.visibilityState === 'hidden') {
        scheduleNext(180);
        return;
      }

      const video = videoRef.current;
      const cap = captureCanvasRef.current;
      const track = activeStreamRef.current?.getVideoTracks()[0];
      if (track && track.readyState === 'ended') {
        setCameraActive(false);
        void startCamera();
        return;
      }

      if (video && video.paused) {
        void video.play().catch(() => {});
      }

      if (
        !video ||
        !cap ||
        video.readyState < 2 ||
        video.videoWidth === 0 ||
        video.videoHeight === 0
      ) {
        scheduleNext(100);
        return;
      }

      try {
        const targetW = Math.min(384, video.videoWidth);
        const targetH = Math.max(
          1,
          Math.round((video.videoHeight * targetW) / video.videoWidth)
        );
        if (cap.width !== targetW || cap.height !== targetH) {
          cap.width = targetW;
          cap.height = targetH;
        }
        const capCtx = cap.getContext('2d', { willReadFrequently: true });
        if (!capCtx) {
          scheduleNext(100);
          return;
        }
        capCtx.drawImage(video, 0, 0, targetW, targetH);

        const now = performance.now();
        const embedInterval = registeringRef.current ? 260 : 400;
        const shouldRunEmbed =
          now - lastEmbedRunRef.current >= embedInterval &&
          (registeringRef.current !== null || now >= holdUntilRef.current);

        let faces: Array<{
          box: DetectedFaceBox;
          leftEar: number;
          rightEar: number;
          descriptor?: number[];
        }>;

        if (shouldRunEmbed) {
          lastEmbedRunRef.current = now;
          faces = await withTimeout(
            detectFacesFromMedia(cap),
            4500,
            'Timeout ao analisar rosto'
          );
        } else {
          faces = await withTimeout(
            detectLandmarksFromMedia(cap),
            4500,
            'Timeout ao detectar rosto'
          );
        }

        if (cancelled) return;

        drawBoxes(
          faces.map((f) => f.box),
          targetW,
          targetH
        );

        if (faces.length === 0) {
          eyesClosedRef.current = false;
          lastRecognizedRef.current = null;
          if (!registeringRef.current && now >= holdUntilRef.current) {
            setStatusSafe({ text: 'Procurando rostos...', tone: 'neutral' });
          }
          scheduleNext(85);
          return;
        }

        const biggest = faces.reduce((prev, curr) =>
          curr.box.width > prev.box.width ? curr : prev
        );

        // Decaying-peak EAR blink detection
        const ear = (biggest.leftEar + biggest.rightEar) / 2;
        if (!eyesClosedRef.current && ear > 0.18) {
          peakEarRef.current = Math.max(ear, peakEarRef.current * 0.992);
        }
        const peak = peakEarRef.current;
        const closeThreshold = Math.max(0.20, peak * 0.88);
        const openThreshold = Math.max(0.22, peak * 0.93);

        if (ear < closeThreshold) {
          if (!eyesClosedRef.current) {
            eyesClosedRef.current = true;
            eyesClosedAtRef.current = now;
          }
        } else if (ear >= openThreshold && eyesClosedRef.current) {
          eyesClosedRef.current = false;
          if (now - eyesClosedAtRef.current < 2000) {
            blinkAtRef.current = now;
            const recent = lastRecognizedRef.current;
            if (
              !registeringRef.current &&
              recent &&
              now - recent.at < 2500 &&
              !faceStore.isBlocked(recent.name)
            ) {
              logOnce(recent.name, 'LIBERADO');
              holdUntilRef.current = now + 2500;
              setStatusSafe({
                text: `LIBERADO: ${recent.name} (${recent.score})`,
                tone: 'green',
              });
              blinkAtRef.current = 0;
            }
          }
        }

        if (biggest.box.width < targetW * MIN_FACE_WIDTH_RATIO) {
          if (now >= holdUntilRef.current) {
            setStatusSafe({ text: 'Aproxime-se da camera', tone: 'neutral' });
          }
          scheduleNext(85);
          return;
        }

        if (biggest.descriptor) {
          await handleEmbedding(biggest.descriptor);
        }
      } catch {
        if (!cancelled) {
          setStatusSafe({ text: 'Erro ao ler o rosto', tone: 'red' });
        }
      }

      scheduleNext(85);
    };

    rafId = window.requestAnimationFrame(() => void tick());

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
      window.cancelAnimationFrame(rafId);
    };
  }, [
    modelsReady,
    cameraActive,
    drawBoxes,
    handleEmbedding,
    logOnce,
    setStatusSafe,
    startCamera,
  ]);

  // Fallback photo upload recognition/registration when webcam is unavailable
  const handlePhotoTest = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !modelsReady) return;

    const img = new Image();
    img.src = URL.createObjectURL(file);
    img.onload = async () => {
      try {
        const faces = await detectFacesFromMedia(img);
        if (faces.length === 0) {
          setStatus({ text: 'Nenhum rosto encontrado na foto', tone: 'red' });
          return;
        }
        const biggest = faces.reduce((prev, curr) =>
          curr.box.width > prev.box.width ? curr : prev
        );
        // If registering from a static photo, complete registration or add sample
        if (registeringRef.current) {
          pendingPhotoRef.current = captureCompressedPhoto(img, false);
          while (samplesRef.current.length < SAMPLES_REQUIRED) {
            await handleEmbedding(biggest.descriptor);
          }
        } else {
          // Simulate recent blink for static photo test verification
          blinkAtRef.current = performance.now();
          await handleEmbedding(biggest.descriptor);
        }
      } catch {
        setStatus({ text: 'Erro ao analisar a foto', tone: 'red' });
      } finally {
        URL.revokeObjectURL(img.src);
      }
    };
  };

  // First access handlers (checks local cache first to save Firestore reads)
  const openFirstAccess = () => {
    if (!modelsReady) {
      showToast('Aguarde o carregamento do modelo facial');
      return;
    }
    setFirstAccessCard('');
    setFirstAccessError('');
    setFirstAccessCandidate(null);
    setModalView('firstAccessCard');
  };

  const handleFirstAccessSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = firstAccessCard.trim();
    if (!clean) {
      setFirstAccessError('Informe o numero da carteirinha.');
      return;
    }

    setFirstAccessError('');
    setFirstAccessSearching(true);
    try {
      let candidate: FirstAccessCandidate | null = null;

      // 1. Check local tablet cache first (0 Firestore reads)
      const localMatch = faceStore.findByCardNumber(clean);
      if (localMatch) {
        candidate = {
          id: makePersonDocId(localMatch.name, localMatch.cardNumber),
          name: localMatch.name,
          cardNumber: localMatch.cardNumber || clean,
          blocked: localMatch.blocked,
          photoDataUrl: localMatch.photoDataUrl,
          hasEmbedding: localMatch.embedding.length > 0,
        };
      }

      // 2. If not cached yet on this tablet, query single record in Firestore (at most 1 read)
      if (!candidate && user) {
        const cloudMatch = await findPersonByCardCloud(clean, []);
        if (cloudMatch) {
          candidate = {
            id: cloudMatch.id,
            name: cloudMatch.name,
            cardNumber: cloudMatch.cardNumber || clean,
            blocked: cloudMatch.blocked,
            photoDataUrl: cloudMatch.photoDataUrl,
            hasEmbedding: cloudMatch.embedding.length > 0,
          };
        }
      }

      if (!candidate) {
        setFirstAccessError(
          user
            ? 'Carteirinha nao encontrada no sistema. Procure a administracao.'
            : 'Carteirinha nao encontrada. Conecte este terminal ao painel ou atualize os dados.'
        );
        return;
      }

      if (candidate.blocked) {
        setFirstAccessError(
          `Cadastro bloqueado para ${candidate.name}. Procure a administracao.`
        );
        return;
      }

      setFirstAccessCandidate(candidate);
      setModalView('firstAccessConfirm');
    } catch (err) {
      setFirstAccessError(
        err instanceof Error
          ? err.message
          : 'Erro ao consultar carteirinha no sistema.'
      );
    } finally {
      setFirstAccessSearching(false);
    }
  };

  // Admin handlers
  const openPinPrompt = () => {
    setPinInput('');
    setPinError('');
    setModalView('pin');
  };

  const submitPin = (e: React.FormEvent) => {
    e.preventDefault();
    if (pinInput === faceStore.pin()) {
      setPinError('');
      setModalView('menu');
    } else {
      setPinError('Senha incorreta.');
    }
  };

  const startRegistration = (target: RegisteringTarget) => {
    samplesRef.current = [];
    pendingPhotoRef.current = undefined;
    setSampleCount(0);
    registeringRef.current = target;
    setRegisteringTarget(target);
    setModalView(null);
    setStatus({ text: `Olhe para a camera, ${target.name}...`, tone: 'blue' });
  };

  const submitNewPersonName = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nameInput.trim();
    if (!trimmed) {
      setNameError('Informe o nome da pessoa.');
      return;
    }
    if (faceStore.exists(trimmed)) {
      setNameError('Ja existe. Use Pessoas cadastradas > Recadastrar rosto.');
      return;
    }
    setNameError('');
    startRegistration({
      name: trimmed,
      cardNumber: '',
      blocked: false,
    });
  };

  const handleToggleBlock = async (name: string) => {
    const nextBlocked = !faceStore.isBlocked(name);
    const localPerson = faceStore.all().find((p) => p.name === name);
    faceStore.setBlocked(name, nextBlocked);
    refreshSyncStats();
    if (user) {
      const personId = makePersonDocId(name, localPerson?.cardNumber);
      try {
        await setPersonBlockedCloud(personId, nextBlocked);
      } catch {
        // Ignore if doc doesn't exist in cloud yet
      }
    }
    showToast(nextBlocked ? `${name} bloqueado` : `${name} desbloqueado`);
    setModalView('people');
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPerson) return;
    const trimmed = renameInput.trim();
    if (!trimmed || trimmed === selectedPerson) {
      setModalView('personMenu');
      return;
    }
    if (faceStore.exists(trimmed)) {
      setRenameError('Esse nome ja existe.');
      return;
    }
    const localPerson = faceStore.all().find((p) => p.name === selectedPerson);
    faceStore.rename(selectedPerson, trimmed);
    refreshSyncStats();
    if (user) {
      const personId = makePersonDocId(selectedPerson, localPerson?.cardNumber);
      try {
        await renamePersonCloud(personId, trimmed);
      } catch {
        // Ignore if not synced yet
      }
    }
    setSelectedPerson(trimmed);
    showToast(`Renomeado para ${trimmed}`);
    setModalView('people');
  };

  const handleDeletePerson = async () => {
    if (!selectedPerson) return;
    const target = selectedPerson;
    const localPerson = faceStore.all().find((p) => p.name === target);
    faceStore.remove(target);
    refreshSyncStats();
    if (user) {
      const personId = makePersonDocId(target, localPerson?.cardNumber);
      try {
        await deletePersonCloud(personId);
      } catch {
        // Ignore if not synced yet
      }
    }
    setSelectedPerson(null);
    showToast(`${target} apagado`);
    setModalView('people');
  };

  const handleSavePin = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newPinInput.trim();
    if (trimmed.length < 4) {
      setNewPinError('Minimo 4 digitos.');
      return;
    }
    faceStore.setPin(trimmed);
    setNewPinInput('');
    setNewPinError('');
    showToast('Senha alterada');
    setModalView('menu');
  };

  const handleSaveTabletAndConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnectError('');
    const cleanNum = tabletNumberInput.trim() || '01';
    faceStore.setTabletNumber(cleanNum);
    if (tabletInput.trim()) {
      faceStore.setTabletName(tabletInput.trim());
    } else {
      faceStore.setTabletName(`Catraca ${cleanNum}`);
    }
    refreshSyncStats();
    if (!user) {
      if (!connectEmail.trim() || !connectPassword) {
        setConnectError('Preencha e-mail e senha ou entre com Google.');
        return;
      }
      try {
        await signInWithEmailAndPassword(auth, connectEmail.trim(), connectPassword);
        setConnectPassword('');
        showToast('Conectado ao painel na nuvem');
        setModalView('menu');
      } catch (err) {
        setConnectError(formatAuthError(err));
      }
    } else {
      showToast('Configuracao da catraca salva');
      setModalView('menu');
      void handleSyncNow(true);
    }
  };

  const handleConnectGoogle = async () => {
    setConnectError('');
    faceStore.setTabletNumber(tabletNumberInput.trim() || '01');
    if (tabletInput.trim()) {
      faceStore.setTabletName(tabletInput.trim());
    }
    refreshSyncStats();
    try {
      await signInWithPopup(auth, googleProvider);
      showToast('Conectado ao painel na nuvem');
      setModalView('menu');
    } catch (err) {
      setConnectError(formatAuthError(err));
    }
  };

  const handleDisconnectCloud = async () => {
    await signOut(auth);
    showToast('Desconectado do painel');
  };

  const handleClearAll = () => {
    faceStore.clear();
    refreshSyncStats();
    setModalView(null);
    setStatus({ text: 'Cadastros apagados', tone: 'neutral' });
    showToast('Todos os cadastros locais foram apagados');
  };

  const bannerToneClasses: Record<KioskStatus['tone'], string> = {
    neutral: 'bg-slate-950/85 border-slate-700/80 text-white',
    green: 'bg-emerald-800/90 border-emerald-500/70 text-white',
    red: 'bg-red-800/90 border-red-500/70 text-white',
    blue: 'bg-blue-800/90 border-blue-500/70 text-white',
  };

  const StatusIcon =
    status.tone === 'green'
      ? CheckCircle2
      : status.tone === 'red'
        ? ShieldAlert
        : status.tone === 'blue'
          ? Eye
          : ScanFace;

  return (
    <div
      className={`relative w-full ${
        fullscreen ? 'h-screen' : 'h-[calc(100vh-3.5rem)]'
      } bg-black overflow-hidden select-none`}
    >
      {/* Live Camera Feed */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={`w-full h-full object-cover ${
          facingMode === 'user' ? '-scale-x-100' : ''
        } ${cameraActive ? 'opacity-100' : 'opacity-0'}`}
      />

      {/* Face Bounding Box Overlay (FaceOverlayView equivalent) */}
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full pointer-events-none"
      />

      {/* Camera unavailable / fallback state */}
      {!cameraActive && (
        <div className="absolute inset-0 flex items-center justify-center p-6 bg-slate-950">
          <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-xl p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center mx-auto text-slate-300">
              <Camera className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-semibold text-slate-100">
                Camera indisponivel
              </h2>
              <p className="text-sm text-slate-400">
                {cameraError ||
                  'Autorize o uso da camera para iniciar a catraca facial.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => void startCamera()}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors"
              >
                <RefreshCw className="w-4 h-4" />
                Ativar camera
              </button>
              <button
                type="button"
                disabled={!modelsReady}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors disabled:opacity-50"
              >
                <ImagePlus className="w-4 h-4" />
                Testar com foto
              </button>
            </div>
          </div>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handlePhotoTest}
      />

      {/* Top-Left Status Banner */}
      <div className="absolute top-4 left-4 right-4 sm:right-auto z-20 flex flex-wrap items-center gap-2.5">
        <div
          className={`inline-flex items-center gap-3 px-4 py-3 rounded-xl border backdrop-blur-md shadow-lg transition-colors ${bannerToneClasses[status.tone]}`}
        >
          <StatusIcon className="w-6 h-6 shrink-0" />
          <span className="text-lg sm:text-xl font-semibold tracking-tight">
            {status.text}
          </span>
        </div>

        {registeringTarget ? (
          <button
            type="button"
            onClick={() => {
              registeringRef.current = null;
              pendingPhotoRef.current = undefined;
              setRegisteringTarget(null);
              samplesRef.current = [];
              setSampleCount(0);
              setStatus({ text: 'Procurando rostos...', tone: 'neutral' });
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-3 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-100 border border-slate-700 text-sm font-medium backdrop-blur-md transition-colors"
          >
            <X className="w-4 h-4" />
            Cancelar ({sampleCount}/{SAMPLES_REQUIRED})
          </button>
        ) : (
          ((status.tone === 'red' &&
            status.text.startsWith('Nao reconhecido')) ||
            status.text === 'Nenhuma biometria cadastrada' ||
            status.text === 'Nenhuma pessoa cadastrada') && (
            <button
              type="button"
              onClick={openFirstAccess}
              className="inline-flex items-center gap-2 px-4 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white border border-blue-400/40 text-sm font-semibold shadow-lg transition-colors"
            >
              <UserPlus className="w-4 h-4" />
              Primeiro Acesso
            </button>
          )
        )}
      </div>

      {/* Transient Feedback Toast */}
      {toastMsg && (
        <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-30 px-4 py-2.5 rounded-lg bg-slate-900/95 border border-slate-700 text-slate-100 text-sm font-medium shadow-xl">
          {toastMsg}
        </div>
      )}

      {/* Bottom-Left Discreet Terminal Label */}
      <div className="absolute bottom-4 left-4 z-20 px-2.5 py-1 rounded-md bg-slate-950/65 border border-slate-800/80 backdrop-blur-sm text-[11px] font-medium text-slate-300/90">
        Nº {tabletNumber} · {tabletName}
        {pendingCount > 0 ? ` · ${pendingCount} pendente(s)` : ''}
      </div>

      {/* Bottom-Right Compact Controls (only Camera flip + Administrar) */}
      <div className="absolute bottom-4 right-4 z-20 flex flex-wrap items-center justify-end gap-1.5">
        {cameraActive && (
          <button
            type="button"
            onClick={() =>
              setFacingMode((prev) =>
                prev === 'user' ? 'environment' : 'user'
              )
            }
            title="Alternar camera"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-950/75 hover:bg-slate-900 text-slate-200 border border-slate-700/80 backdrop-blur-md text-xs font-medium transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Camera</span>
          </button>
        )}

        <button
          type="button"
          onClick={openPinPrompt}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900/85 hover:bg-slate-800 text-slate-100 border border-slate-700 backdrop-blur-md text-xs font-semibold shadow-md transition-colors"
        >
          <Settings2 className="w-3.5 h-3.5" />
          Administrar
        </button>
      </div>

      {/* Model error notice */}
      {modelError && (
        <div className="absolute bottom-12 left-4 z-20 px-3 py-2 rounded-lg bg-red-950/90 border border-red-800 text-red-200 text-xs">
          Erro ao carregar modelo facial: {modelError}
        </div>
      )}

      {/* Modal 1: PIN Entry */}
      <Modal
        open={modalView === 'pin'}
        title="Senha do administrador"
        onClose={() => setModalView(null)}
        maxWidth="max-w-sm"
      >
        <form onSubmit={submitPin} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="admin-pin"
              className="block text-sm text-slate-300 font-medium"
            >
              Senha (padrao inicial: 1234)
            </label>
            <input
              id="admin-pin"
              type="password"
              inputMode="numeric"
              autoFocus
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              placeholder="Digite a senha"
              className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            />
            {pinError && <p className="text-sm text-red-400">{pinError}</p>}
          </div>
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setModalView(null)}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors"
            >
              Entrar
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 2: Admin Menu */}
      <Modal
        open={modalView === 'menu'}
        title={`${tabletName} · ${user ? 'Nuvem conectada' : 'Offline'}`}
        onClose={() => setModalView(null)}
      >
        <div className="space-y-3">
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncNow(false)}
            className="w-full px-4 py-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-left transition-colors disabled:opacity-60 flex items-center justify-between gap-3"
          >
            <div>
              <div className="text-sm font-semibold flex items-center gap-2">
                <RefreshCw
                  className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`}
                />
                {syncing
                  ? 'Atualizando dados...'
                  : 'Atualizar dados (baixar e enviar)'}
              </div>
              <div className="text-xs text-blue-100/85 mt-0.5">
                {lastSyncAt > 0
                  ? `Ultima atualizacao: ${new Date(lastSyncAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
                  : 'Ainda nao atualizado com a nuvem'}
              </div>
            </div>
            {pendingCount > 0 && (
              <span className="text-xs font-mono-tabular bg-blue-950/70 px-2.5 py-1 rounded-md shrink-0">
                {pendingCount} pendente(s)
              </span>
            )}
          </button>

          <div className="divide-y divide-slate-800 border border-slate-800 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => {
                if (!modelsReady) {
                  showToast('Modelo nao carregado');
                  return;
                }
                setNameInput('');
                setNameError('');
                setModalView('registerName');
              }}
              className="w-full text-left px-4 py-3 text-sm font-medium text-slate-100 hover:bg-slate-800/80 transition-colors"
            >
              Cadastrar pessoa
            </button>
            <button
              type="button"
              onClick={() => {
                setPeopleList(faceStore.names());
                setModalView('people');
              }}
              className="w-full text-left px-4 py-3 text-sm font-medium text-slate-100 hover:bg-slate-800/80 transition-colors flex items-center justify-between"
            >
              <span>Pessoas cadastradas</span>
              <span className="text-xs font-mono-tabular text-slate-400">
                {peopleList.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setLocalLogs(accessLog.recent(100));
                setModalView('logs');
              }}
              className="w-full text-left px-4 py-3 text-sm font-medium text-slate-100 hover:bg-slate-800/80 transition-colors"
            >
              Historico de acessos
            </button>
            <button
              type="button"
              onClick={() => {
                setTabletNumberInput(faceStore.tabletNumber());
                setTabletInput(faceStore.tabletName());
                setConnectError('');
                setModalView('connect');
              }}
              className="w-full text-left px-4 py-3 text-sm font-medium text-slate-100 hover:bg-slate-800/80 transition-colors flex items-center justify-between"
            >
              <span>Numero da catraca e nuvem</span>
              <span className="text-xs text-slate-400">
                Nº {tabletNumber} · {tabletName}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                const cfg = esp32Service.getConfig();
                setEsp32Enabled(cfg.enabled);
                setEsp32Url(cfg.url);
                setEsp32Method(cfg.method);
                setEsp32TestMsg('');
                setModalView('esp32');
              }}
              className="w-full text-left px-4 py-3 text-sm font-medium text-slate-100 hover:bg-slate-800/80 transition-colors flex items-center justify-between"
            >
              <span>Acionamento ESP32 (Rele)</span>
              <span
                className={`text-xs ${
                  esp32Enabled ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                {esp32Enabled ? 'Ativo' : 'Desativado'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setNewPinInput('');
                setNewPinError('');
                setModalView('changePin');
              }}
              className="w-full text-left px-4 py-3 text-sm font-medium text-slate-100 hover:bg-slate-800/80 transition-colors"
            >
              Trocar senha
            </button>
            <button
              type="button"
              onClick={() => {
                if (user) {
                  showToast('Apagar todos: use o painel web');
                  return;
                }
                setModalView('confirmClear');
              }}
              className="w-full text-left px-4 py-3 text-sm font-medium text-red-400 hover:bg-slate-800/80 transition-colors"
            >
              Apagar todos os cadastros
            </button>
          </div>
        </div>
      </Modal>

      {/* Modal 3: Ask Name for Registration */}
      <Modal
        open={modalView === 'registerName'}
        title="Nome da pessoa"
        onClose={() => setModalView('menu')}
        maxWidth="max-w-sm"
      >
        <form onSubmit={submitNewPersonName} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="register-name"
              className="block text-sm text-slate-300 font-medium"
            >
              Nome completo
            </label>
            <input
              id="register-name"
              type="text"
              autoFocus
              maxLength={120}
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="Nome"
              className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            />
            {nameError && <p className="text-sm text-red-400">{nameError}</p>}
          </div>
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setModalView('menu')}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors"
            >
              Cadastrar
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 4: People List */}
      <Modal
        open={modalView === 'people'}
        title={`Pessoas cadastradas (${peopleList.length})`}
        onClose={() => setModalView('menu')}
      >
        {peopleList.length === 0 ? (
          <p className="text-sm text-slate-400 py-4 text-center">
            Nenhuma pessoa cadastrada.
          </p>
        ) : (
          <div className="max-h-80 overflow-y-auto divide-y divide-slate-800 border border-slate-800 rounded-lg">
            {faceStore.all().map((person) => (
              <button
                key={person.name}
                type="button"
                onClick={() => {
                  setSelectedPerson(person.name);
                  setModalView('personMenu');
                }}
                className="w-full text-left px-4 py-3 text-sm hover:bg-slate-800/80 transition-colors flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="font-medium text-slate-100 truncate">
                    {person.name}
                  </div>
                  <div className="text-xs text-slate-400 flex items-center gap-2">
                    {person.cardNumber && (
                      <span className="font-mono-tabular">
                        Carteirinha {person.cardNumber}
                      </span>
                    )}
                    {person.embedding.length === 0 && (
                      <span className="text-amber-400">Sem biometria</span>
                    )}
                  </div>
                </div>
                <span
                  className={`text-xs shrink-0 ${
                    person.blocked ? 'text-red-400' : 'text-emerald-400'
                  }`}
                >
                  {person.blocked ? 'Bloqueado' : 'Ativo'}
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="flex justify-end pt-4">
          <button
            type="button"
            onClick={() => setModalView('menu')}
            className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
          >
            Voltar
          </button>
        </div>
      </Modal>

      {/* Modal 5: Person Actions */}
      <Modal
        open={modalView === 'personMenu' && selectedPerson !== null}
        title={selectedPerson || ''}
        onClose={() => setModalView('people')}
        maxWidth="max-w-sm"
      >
        {selectedPerson && (
          <div className="space-y-4">
            <div className="divide-y divide-slate-800 border border-slate-800 rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => void handleToggleBlock(selectedPerson)}
                className="w-full text-left px-4 py-3 text-sm font-medium text-slate-100 hover:bg-slate-800/80 transition-colors"
              >
                {faceStore.isBlocked(selectedPerson)
                  ? 'Desbloquear'
                  : 'Bloquear'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setRenameInput(selectedPerson);
                  setRenameError('');
                  setModalView('renamePerson');
                }}
                className="w-full text-left px-4 py-3 text-sm font-medium text-slate-100 hover:bg-slate-800/80 transition-colors"
              >
                Renomear
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!modelsReady) {
                    showToast('Modelo nao carregado');
                    return;
                  }
                  const localPerson = faceStore
                    .all()
                    .find((p) => p.name === selectedPerson);
                  startRegistration({
                    name: selectedPerson,
                    cardNumber: localPerson?.cardNumber || '',
                    blocked: localPerson?.blocked ?? false,
                    existingId: localPerson?.cardNumber
                      ? makePersonDocId(selectedPerson, localPerson.cardNumber)
                      : undefined,
                  });
                }}
                className="w-full text-left px-4 py-3 text-sm font-medium text-slate-100 hover:bg-slate-800/80 transition-colors"
              >
                Recadastrar rosto
              </button>
              <button
                type="button"
                onClick={() => setModalView('confirmDeletePerson')}
                className="w-full text-left px-4 py-3 text-sm font-medium text-red-400 hover:bg-slate-800/80 transition-colors"
              >
                Apagar
              </button>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setModalView('people')}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
              >
                Voltar
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal 6: Rename Person */}
      <Modal
        open={modalView === 'renamePerson' && selectedPerson !== null}
        title="Novo nome"
        onClose={() => setModalView('personMenu')}
        maxWidth="max-w-sm"
      >
        <form onSubmit={handleRenameSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <input
              type="text"
              autoFocus
              maxLength={120}
              value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            />
            {renameError && (
              <p className="text-sm text-red-400">{renameError}</p>
            )}
          </div>
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setModalView('personMenu')}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors"
            >
              Salvar
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 7: Confirm Delete Person */}
      <Modal
        open={modalView === 'confirmDeletePerson' && selectedPerson !== null}
        title={`Apagar ${selectedPerson}?`}
        onClose={() => setModalView('personMenu')}
        maxWidth="max-w-sm"
      >
        <p className="text-sm text-slate-300 mb-4">
          A catraca deixara de reconhecer esta pessoa.
        </p>
        <div className="flex justify-end gap-2.5">
          <button
            type="button"
            onClick={() => setModalView('personMenu')}
            className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void handleDeletePerson()}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-red-600 hover:bg-red-500 text-white transition-colors"
          >
            Apagar
          </button>
        </div>
      </Modal>

      {/* Modal 8: Local Access Logs */}
      <Modal
        open={modalView === 'logs'}
        title="Ultimos acessos"
        onClose={() => setModalView('menu')}
        maxWidth="max-w-lg"
      >
        {localLogs.length === 0 ? (
          <p className="text-sm text-slate-400 py-4 text-center">
            Nenhum acesso registrado.
          </p>
        ) : (
          <div className="max-h-80 overflow-y-auto divide-y divide-slate-800 border border-slate-800 rounded-lg">
            {localLogs.map((entry, idx) => (
              <div
                key={`${entry.time}-${idx}`}
                className="px-3.5 py-2.5 text-sm flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="text-xs font-mono-tabular text-slate-400 shrink-0">
                    {new Date(entry.time).toLocaleString('pt-BR', {
                      day: '2-digit',
                      month: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                  <span className="text-slate-100 font-medium truncate">
                    {entry.name}
                  </span>
                </div>
                <span
                  className={`text-xs font-medium shrink-0 inline-flex items-center gap-1 ${
                    entry.event === 'LIBERADO'
                      ? 'text-emerald-400'
                      : 'text-red-400'
                  }`}
                >
                  {entry.event === 'LIBERADO' ? (
                    <UserCheck className="w-3.5 h-3.5" />
                  ) : (
                    <ShieldAlert className="w-3.5 h-3.5" />
                  )}
                  {entry.event}
                </span>
              </div>
            ))}
          </div>
        )}
        <div className="flex justify-end pt-4">
          <button
            type="button"
            onClick={() => setModalView('menu')}
            className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
          >
            Fechar
          </button>
        </div>
      </Modal>

      {/* Modal 9: Terminal Identification & Cloud Connection */}
      <Modal
        open={modalView === 'connect'}
        title="Numero da catraca e nuvem"
        onClose={() => setModalView('menu')}
        maxWidth="max-w-sm"
      >
        <form onSubmit={handleSaveTabletAndConnect} className="space-y-4">
          <div className="grid grid-cols-3 gap-2.5">
            <div className="space-y-1.5">
              <label
                htmlFor="tablet-number"
                className="block text-xs text-slate-300 font-medium"
              >
                Numero
              </label>
              <input
                id="tablet-number"
                type="text"
                maxLength={20}
                value={tabletNumberInput}
                onChange={(e) => setTabletNumberInput(e.target.value)}
                placeholder="01"
                className="w-full px-3 py-2 text-sm font-mono-tabular rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
              />
            </div>

            <div className="col-span-2 space-y-1.5">
              <label
                htmlFor="tablet-name"
                className="block text-xs text-slate-300 font-medium"
              >
                Nome da catraca
              </label>
              <input
                id="tablet-name"
                type="text"
                maxLength={80}
                value={tabletInput}
                onChange={(e) => setTabletInput(e.target.value)}
                placeholder="Ex: Catraca 01"
                className="w-full px-3 py-2 text-sm rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          {user ? (
            <div className="p-3 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 space-y-1.5">
              <p className="font-medium text-emerald-400">
                Conectado ao Firebase
              </p>
              <p className="truncate text-slate-400">{user.email}</p>
              <p className="text-slate-300">
                Local: {tabletLocation || 'Definido no painel Admin'}
              </p>
              <p className="text-slate-300">
                Lista:{' '}
                {tabletListName === 'Todas'
                  ? 'Todas as pessoas'
                  : tabletListName}
              </p>
              <button
                type="button"
                disabled={syncing}
                onClick={() => {
                  setModalView('menu');
                  void handleSyncNow(true);
                }}
                className="w-full mt-1 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors disabled:opacity-50"
              >
                Forcar sincronizacao completa
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1">
                <label
                  htmlFor="connect-email"
                  className="block text-xs text-slate-400"
                >
                  E-mail da catraca
                </label>
                <input
                  id="connect-email"
                  type="email"
                  value={connectEmail}
                  onChange={(e) => setConnectEmail(e.target.value)}
                  placeholder="catraca@dma10facial.com.br"
                  className="w-full px-3.5 py-2 text-sm rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="connect-pass"
                  className="block text-xs text-slate-400"
                >
                  Senha
                </label>
                <input
                  id="connect-pass"
                  type="password"
                  value={connectPassword}
                  onChange={(e) => setConnectPassword(e.target.value)}
                  placeholder="Senha"
                  className="w-full px-3.5 py-2 text-sm rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
              {connectError && (
                <p className="text-xs text-red-400">{connectError}</p>
              )}
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            {user ? (
              <button
                type="button"
                onClick={() => void handleDisconnectCloud()}
                className="px-3.5 py-2 text-sm font-medium rounded-lg border border-red-800/70 text-red-400 hover:bg-red-950/40 transition-colors mr-auto"
              >
                Desconectar
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleConnectGoogle()}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors mr-auto"
              >
                Google
              </button>
            )}
            <button
              type="button"
              onClick={() => setModalView('menu')}
              className="px-3.5 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors"
            >
              {user ? 'Salvar numero' : 'Conectar'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 10: Change PIN */}
      <Modal
        open={modalView === 'changePin'}
        title="Trocar senha"
        onClose={() => setModalView('menu')}
        maxWidth="max-w-sm"
      >
        <form onSubmit={handleSavePin} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="new-pin"
              className="block text-sm text-slate-300 font-medium"
            >
              Nova senha (minimo 4 numeros)
            </label>
            <input
              id="new-pin"
              type="password"
              inputMode="numeric"
              autoFocus
              value={newPinInput}
              onChange={(e) => setNewPinInput(e.target.value)}
              placeholder="Minimo 4 digitos"
              className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            />
            {newPinError && (
              <p className="text-sm text-red-400">{newPinError}</p>
            )}
          </div>
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setModalView('menu')}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors"
            >
              Salvar
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 11: Confirm Clear All */}
      <Modal
        open={modalView === 'confirmClear'}
        title="Apagar TODOS os cadastros?"
        onClose={() => setModalView('menu')}
        maxWidth="max-w-sm"
      >
        <p className="text-sm text-slate-300 mb-4">
          Todos os rostos salvos neste dispositivo serao removidos.
        </p>
        <div className="flex justify-end gap-2.5">
          <button
            type="button"
            onClick={() => setModalView('menu')}
            className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleClearAll}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-red-600 hover:bg-red-500 text-white transition-colors"
          >
            Apagar
          </button>
        </div>
      </Modal>
      {/* Modal 12: First Access - Card Number Lookup */}
      <Modal
        open={modalView === 'firstAccessCard'}
        title="Primeiro acesso"
        onClose={() => setModalView(null)}
        maxWidth="max-w-sm"
      >
        <form onSubmit={handleFirstAccessSearch} className="space-y-4">
          <p className="text-sm text-slate-300">
            Digite o numero da sua carteirinha para localizar seu cadastro no
            sistema e registrar sua foto facial.
          </p>
          <div className="space-y-1.5">
            <label
              htmlFor="first-access-card"
              className="block text-sm text-slate-300 font-medium"
            >
              Numero da carteirinha
            </label>
            <input
              id="first-access-card"
              type="text"
              autoFocus
              maxLength={60}
              value={firstAccessCard}
              onChange={(e) => setFirstAccessCard(e.target.value)}
              placeholder="Ex: 10245"
              className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 font-mono-tabular focus:outline-none focus:border-blue-500"
            />
            {firstAccessError && (
              <p className="text-sm text-red-400">{firstAccessError}</p>
            )}
          </div>
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setModalView(null)}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={firstAccessSearching}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors disabled:opacity-60"
            >
              {firstAccessSearching ? 'Buscando...' : 'Buscar'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 13: First Access - Confirm Identity */}
      <Modal
        open={modalView === 'firstAccessConfirm' && firstAccessCandidate !== null}
        title="Confirmar seus dados"
        onClose={() => setModalView('firstAccessCard')}
        maxWidth="max-w-sm"
      >
        {firstAccessCandidate && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center gap-3.5">
              {firstAccessCandidate.photoDataUrl ? (
                <img
                  src={firstAccessCandidate.photoDataUrl}
                  alt={firstAccessCandidate.name}
                  className="w-14 h-14 rounded-lg object-cover border border-slate-700 shrink-0"
                />
              ) : (
                <div className="w-14 h-14 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center text-base font-semibold text-slate-300 shrink-0">
                  {firstAccessCandidate.name.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="min-w-0 space-y-0.5">
                <div className="font-semibold text-slate-100 text-base truncate">
                  {firstAccessCandidate.name}
                </div>
                <div className="text-xs font-mono-tabular text-slate-300">
                  Carteirinha: {firstAccessCandidate.cardNumber}
                </div>
                <div className="text-xs text-slate-400">
                  {firstAccessCandidate.hasEmbedding
                    ? 'Biometria ja cadastrada (sera atualizada)'
                    : 'Aguardando foto facial'}
                </div>
              </div>
            </div>

            <p className="text-sm font-medium text-slate-200">
              Os dados acima sao seus?
            </p>

            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setFirstAccessError('');
                  setModalView('firstAccessCard');
                }}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
              >
                Nao, corrigir
              </button>
              <button
                type="button"
                onClick={() => {
                  const candidate = firstAccessCandidate;
                  startRegistration({
                    name: candidate.name,
                    cardNumber: candidate.cardNumber,
                    blocked: candidate.blocked,
                    existingId: candidate.id,
                    isFirstAccess: true,
                  });
                  if (!cameraActive) {
                    showToast(
                      'Ative a camera ou clique em Testar com foto para enviar sua foto.'
                    );
                  }
                }}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors"
              >
                Sim, tirar foto
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal 14: ESP32 Relay Integration */}
      <Modal
        open={modalView === 'esp32'}
        title="Acionamento ESP32 (Rele)"
        onClose={() => setModalView('menu')}
        maxWidth="max-w-sm"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            esp32Service.saveConfig({
              enabled: esp32Enabled,
              url: esp32Url,
              method: esp32Method,
            });
            showToast(
              esp32Enabled
                ? 'Acionamento ESP32 ativado'
                : 'Configuracao ESP32 salva'
            );
            setModalView('menu');
          }}
          className="space-y-4"
        >
          <p className="text-xs text-slate-400 leading-relaxed">
            Quando um rosto for <strong className="text-slate-200">LIBERADO</strong>,
            este tablet envia um pulso HTTP na rede Wi-Fi local para o ESP32
            abrir a catraca.
          </p>

          <label className="flex items-center justify-between gap-3 p-3 rounded-lg bg-slate-950 border border-slate-800 cursor-pointer">
            <span className="text-sm font-medium text-slate-100 flex items-center gap-2">
              <Cpu className="w-4 h-4 text-blue-400" />
              Ativar disparo automatico
            </span>
            <input
              type="checkbox"
              checked={esp32Enabled}
              onChange={(e) => setEsp32Enabled(e.target.checked)}
              className="w-4 h-4 accent-blue-600"
            />
          </label>

          <div className="space-y-1.5">
            <label
              htmlFor="esp32-url"
              className="block text-xs text-slate-400"
            >
              Endereco HTTP do ESP32
            </label>
            <input
              id="esp32-url"
              type="url"
              value={esp32Url}
              onChange={(e) => setEsp32Url(e.target.value)}
              placeholder="http://192.168.1.50/liberar"
              className="w-full px-3.5 py-2.5 text-sm font-mono-tabular rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="esp32-method"
              className="block text-xs text-slate-400"
            >
              Metodo HTTP
            </label>
            <select
              id="esp32-method"
              value={esp32Method}
              onChange={(e) =>
                setEsp32Method(e.target.value === 'POST' ? 'POST' : 'GET')
              }
              className="w-full px-3.5 py-2 text-sm rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            >
              <option value="GET">GET (padrao ESP32 WebServer)</option>
              <option value="POST">POST JSON</option>
            </select>
          </div>

          <div className="space-y-2">
            <button
              type="button"
              disabled={esp32Testing}
              onClick={async () => {
                setEsp32Testing(true);
                setEsp32TestMsg('Enviando pulso de teste...');
                const res = await esp32Service.trigger('Teste', tabletName, {
                  enabled: true,
                  url: esp32Url,
                  method: esp32Method,
                });
                setEsp32TestMsg(res.message);
                setEsp32Testing(false);
              }}
              className="w-full px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors disabled:opacity-50"
            >
              {esp32Testing ? 'Testando...' : 'Testar pulso agora'}
            </button>
            {esp32TestMsg && (
              <p className="text-xs text-slate-300">{esp32TestMsg}</p>
            )}
          </div>

          <div className="flex justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setModalView('menu')}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors"
            >
              Salvar
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
