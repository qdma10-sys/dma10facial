import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { signInWithEmailAndPassword, signInWithPopup, signOut } from 'firebase/auth';
import {
  Camera,
  CheckCircle2,
  Eye,
  ImagePlus,
  RefreshCw,
  ScanFace,
  Settings2,
  ShieldAlert,
  UserCheck,
  X,
} from 'lucide-react';
import { auth, formatAuthError, googleProvider } from '../firebase';
import { accessLog } from '../services/accessLog';
import {
  deletePersonCloud,
  findPersonInCloud,
  renamePersonCloud,
  setPersonBlockedCloud,
  uploadLogCloud,
  upsertPersonCloud,
} from '../services/cloudSync';
import {
  averageDescriptors,
  BLINK_WINDOW_MS,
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
import type { CloudPerson, DetectedFaceBox, KioskStatus } from '../types';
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
  | 'changePin'
  | 'confirmClear';

interface KioskViewProps {
  user: User | null;
  cloudPeople: CloudPerson[];
  cloudStatus: string;
}

export function KioskView({ user, cloudPeople, cloudStatus }: KioskViewProps) {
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
  const [registeringName, setRegisteringName] = useState<string | null>(null);
  const [sampleCount, setSampleCount] = useState(0);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Admin dialog states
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
  const [tabletInput, setTabletInput] = useState(() => faceStore.tabletName());
  const [connectEmail, setConnectEmail] = useState('dma10facial@gmail.com');
  const [connectPassword, setConnectPassword] = useState('');
  const [connectError, setConnectError] = useState('');
  const [peopleList, setPeopleList] = useState<string[]>(() => faceStore.names());
  const [localLogs, setLocalLogs] = useState(() => accessLog.recent(100));

  // Mutable refs for real-time recognition loop
  const lastEmbedRunRef = useRef(0);
  const registeringRef = useRef<string | null>(null);
  const samplesRef = useRef<number[][]>([]);
  const openEarBaselineRef = useRef(0.29);
  const eyesClosedRef = useRef(false);
  const eyesClosedAtRef = useRef(0);
  const blinkAtRef = useRef(0);
  const holdUntilRef = useRef(0);
  const lastRecognizedRef = useRef<{ name: string; score: string; at: number } | null>(null);
  const lastLogAtRef = useRef<Map<string, number>>(new Map());
  const userRef = useRef<User | null>(user);
  const cloudPeopleRef = useRef<CloudPerson[]>(cloudPeople);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    cloudPeopleRef.current = cloudPeople;
    setPeopleList(faceStore.names());
  }, [cloudPeople]);

  useEffect(() => {
    registeringRef.current = registeringName;
  }, [registeringName]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);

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
          setStatus({ text: 'Procurando rostos...', tone: 'neutral' });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          setModelError(msg);
          setStatus({ text: `Erro no modelo: ${msg}`, tone: 'red' });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Start camera stream
  const startCamera = useCallback(async () => {
    setCameraError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Navegador sem suporte a camera neste contexto.');
      setCameraActive(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode,
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      const video = videoRef.current;
      if (!video) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      if (video.srcObject instanceof MediaStream) {
        video.srcObject.getTracks().forEach((t) => t.stop());
      }
      video.srcObject = stream;
      await video.play();
      setCameraActive(true);
    } catch {
      setCameraActive(false);
      setCameraError(
        'Permissao da camera negada ou nenhuma camera detectada. Voce pode tentar novamente ou testar com uma foto.'
      );
    }
  }, [facingMode]);

  useEffect(() => {
    void startCamera();
    const videoEl = videoRef.current;
    return () => {
      if (videoEl && videoEl.srcObject instanceof MediaStream) {
        videoEl.srcObject.getTracks().forEach((t) => t.stop());
      }
    };
  }, [startCamera]);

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

  const logOnce = useCallback((name: string, event: 'LIBERADO' | 'BLOQUEADO') => {
    const key = `${name}|${event}`;
    const now = performance.now();
    const last = lastLogAtRef.current.get(key);
    if (last === undefined || now - last > 10_000) {
      const tablet = faceStore.tabletName();
      accessLog.add(name, event, tablet);
      lastLogAtRef.current.set(key, now);
      const currentUser = userRef.current;
      if (currentUser) {
        void uploadLogCloud(currentUser, name, event, tablet).catch((err) => {
          console.error('Erro ao enviar acesso para a nuvem:', err);
        });
      }
    }
  }, []);

  const handleEmbedding = useCallback(
    async (vec: number[]) => {
      const regName = registeringRef.current;
      if (regName) {
        samplesRef.current.push(vec);
        const count = samplesRef.current.length;
        setSampleCount(count);
        setStatus({
          text: `Cadastrando ${regName}... ${count}/${SAMPLES_REQUIRED}`,
          tone: 'blue',
        });

        if (count >= SAMPLES_REQUIRED) {
          const finalVec = averageDescriptors(samplesRef.current);
          const existingBlocked = faceStore.isBlocked(regName);
          faceStore.save(regName, finalVec, existingBlocked);
          setPeopleList(faceStore.names());

          const currentUser = userRef.current;
          if (currentUser) {
            const existingCloud = findPersonInCloud(cloudPeopleRef.current, regName);
            try {
              await upsertPersonCloud(
                currentUser,
                regName,
                finalVec,
                existingCloud ? existingCloud.blocked : existingBlocked,
                existingCloud?.id
              );
            } catch (err) {
              console.error('Erro ao salvar pessoa na nuvem:', err);
            }
          }

          registeringRef.current = null;
          setRegisteringName(null);
          samplesRef.current = [];
          setSampleCount(0);
          holdUntilRef.current = performance.now() + 2200;
          setStatus({ text: `Cadastrado: ${regName}`, tone: 'green' });
        }
        return;
      }

      const known = faceStore.all();
      if (known.length === 0) {
        lastRecognizedRef.current = null;
        setStatus({ text: 'Nenhuma pessoa cadastrada', tone: 'neutral' });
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
        setStatus({ text: `Nao reconhecido (${scoreStr})`, tone: 'red' });
        return;
      }

      if (faceStore.isBlocked(bestName)) {
        lastRecognizedRef.current = null;
        logOnce(bestName, 'BLOQUEADO');
        setStatus({ text: `ACESSO BLOQUEADO: ${bestName}`, tone: 'red' });
        return;
      }

      const now = performance.now();
      lastRecognizedRef.current = { name: bestName, score: scoreStr, at: now };

      const blinkedRecently = now - blinkAtRef.current <= BLINK_WINDOW_MS;
      if (blinkedRecently) {
        logOnce(bestName, 'LIBERADO');
        holdUntilRef.current = now + 2500;
        setStatus({ text: `LIBERADO: ${bestName} (${scoreStr})`, tone: 'green' });
        blinkAtRef.current = 0;
      } else if (now >= holdUntilRef.current) {
        setStatus({
          text: `${bestName}: pisque os olhos (${scoreStr})`,
          tone: 'blue',
        });
      }
    },
    [logOnce]
  );

  // Real-time fast landmark (blink) + periodic embedding recognition loop
  useEffect(() => {
    if (!modelsReady || !cameraActive) return;

    let cancelled = false;
    let timeoutId = 0;

    const tick = async () => {
      if (cancelled) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) {
        timeoutId = window.setTimeout(() => void tick(), 100);
        return;
      }

      try {
        const now = performance.now();
        const embedInterval = registeringRef.current ? 260 : 420;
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
          faces = await detectFacesFromMedia(video);
        } else {
          faces = await detectLandmarksFromMedia(video);
        }

        if (cancelled) return;

        drawBoxes(
          faces.map((f) => f.box),
          video.videoWidth,
          video.videoHeight
        );

        if (faces.length === 0) {
          eyesClosedRef.current = false;
          lastRecognizedRef.current = null;
          if (!registeringRef.current && now >= holdUntilRef.current) {
            setStatus({ text: 'Procurando rostos...', tone: 'neutral' });
          }
          timeoutId = window.setTimeout(() => void tick(), 60);
          return;
        }

        const biggest = faces.reduce((prev, curr) =>
          curr.box.width > prev.box.width ? curr : prev
        );

        // Adaptive EAR blink detection
        const ear = (biggest.leftEar + biggest.rightEar) / 2;
        const base = openEarBaselineRef.current;
        const closeThreshold = Math.min(base - 0.03, base * 0.85);
        const openThreshold = Math.max(0.20, base * 0.91);

        if (!eyesClosedRef.current && ear > 0.20) {
          if (ear >= base) {
            openEarBaselineRef.current = base * 0.8 + ear * 0.2;
          } else if (ear >= closeThreshold) {
            openEarBaselineRef.current = base * 0.95 + ear * 0.05;
          }
        }

        if (ear < closeThreshold || ear < 0.20) {
          if (!eyesClosedRef.current) {
            eyesClosedRef.current = true;
            eyesClosedAtRef.current = now;
          }
        } else if (ear > openThreshold && eyesClosedRef.current) {
          eyesClosedRef.current = false;
          if (now - eyesClosedAtRef.current < 1600) {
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
              setStatus({
                text: `LIBERADO: ${recent.name} (${recent.score})`,
                tone: 'green',
              });
              blinkAtRef.current = 0;
            }
          }
        }

        if (biggest.box.width < video.videoWidth * MIN_FACE_WIDTH_RATIO) {
          if (now >= holdUntilRef.current) {
            setStatus({ text: 'Aproxime-se da camera', tone: 'neutral' });
          }
          timeoutId = window.setTimeout(() => void tick(), 60);
          return;
        }

        if (biggest.descriptor) {
          await handleEmbedding(biggest.descriptor);
        }
      } catch {
        if (!cancelled) {
          setStatus({ text: 'Erro ao ler o rosto', tone: 'red' });
        }
      }

      if (!cancelled) {
        timeoutId = window.setTimeout(() => void tick(), 45);
      }
    };

    timeoutId = window.setTimeout(() => void tick(), 60);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [modelsReady, cameraActive, drawBoxes, handleEmbedding, logOnce]);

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

  const startRegistration = (name: string) => {
    samplesRef.current = [];
    setSampleCount(0);
    registeringRef.current = name;
    setRegisteringName(name);
    setModalView(null);
    setStatus({ text: `Olhe para a camera, ${name}...`, tone: 'blue' });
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
    startRegistration(trimmed);
  };

  const handleToggleBlock = async (name: string) => {
    const nextBlocked = !faceStore.isBlocked(name);
    faceStore.setBlocked(name, nextBlocked);
    setPeopleList(faceStore.names());
    if (user) {
      const cloudP = findPersonInCloud(cloudPeople, name);
      if (cloudP) {
        await setPersonBlockedCloud(cloudP.id, nextBlocked);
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
    faceStore.rename(selectedPerson, trimmed);
    setPeopleList(faceStore.names());
    if (user) {
      const cloudP = findPersonInCloud(cloudPeople, selectedPerson);
      if (cloudP) {
        await renamePersonCloud(cloudP.id, trimmed);
      }
    }
    setSelectedPerson(trimmed);
    showToast(`Renomeado para ${trimmed}`);
    setModalView('people');
  };

  const handleDeletePerson = async () => {
    if (!selectedPerson) return;
    const target = selectedPerson;
    faceStore.remove(target);
    setPeopleList(faceStore.names());
    if (user) {
      const cloudP = findPersonInCloud(cloudPeople, target);
      if (cloudP) {
        await deletePersonCloud(cloudP.id);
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
    faceStore.setTabletName(tabletInput);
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
      showToast('Nome do terminal salvo');
      setModalView('menu');
    }
  };

  const handleConnectGoogle = async () => {
    setConnectError('');
    faceStore.setTabletName(tabletInput);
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
    setPeopleList([]);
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
    <div className="relative w-full h-[calc(100vh-3.5rem)] bg-black overflow-hidden select-none">
      {/* Live Camera Feed */}
      <video
        ref={videoRef}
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

        {registeringName && (
          <button
            type="button"
            onClick={() => {
              registeringRef.current = null;
              setRegisteringName(null);
              samplesRef.current = [];
              setSampleCount(0);
              setStatus({ text: 'Procurando rostos...', tone: 'neutral' });
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-3 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-100 border border-slate-700 text-sm font-medium backdrop-blur-md transition-colors"
          >
            <X className="w-4 h-4" />
            Cancelar ({sampleCount}/{SAMPLES_REQUIRED})
          </button>
        )}
      </div>

      {/* Transient Feedback Toast */}
      {toastMsg && (
        <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-30 px-4 py-2.5 rounded-lg bg-slate-900/95 border border-slate-700 text-slate-100 text-sm font-medium shadow-xl">
          {toastMsg}
        </div>
      )}

      {/* Bottom-Right Controls */}
      <div className="absolute bottom-5 right-5 z-20 flex items-center gap-2.5">
        {cameraActive && (
          <>
            <button
              type="button"
              disabled={!modelsReady}
              onClick={() => fileInputRef.current?.click()}
              title="Testar com foto"
              className="min-h-[44px] inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-slate-950/80 hover:bg-slate-900 text-slate-200 border border-slate-700/80 backdrop-blur-md text-sm font-medium transition-colors disabled:opacity-50"
            >
              <ImagePlus className="w-4 h-4" />
              <span className="hidden sm:inline">Foto</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setFacingMode((prev) =>
                  prev === 'user' ? 'environment' : 'user'
                )
              }
              title="Alternar camera"
              className="min-h-[44px] inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-slate-950/80 hover:bg-slate-900 text-slate-200 border border-slate-700/80 backdrop-blur-md text-sm font-medium transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
              <span className="hidden sm:inline">Camera</span>
            </button>
          </>
        )}

        <button
          type="button"
          onClick={openPinPrompt}
          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-white border border-slate-700 backdrop-blur-md text-sm font-semibold shadow-lg transition-colors"
        >
          <Settings2 className="w-4 h-4" />
          Administrar
        </button>
      </div>

      {/* Model error notice */}
      {modelError && (
        <div className="absolute bottom-5 left-5 z-20 px-4 py-2.5 rounded-lg bg-red-950/90 border border-red-800 text-red-200 text-sm">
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
        title={`Administrar · ${cloudStatus}`}
        onClose={() => setModalView(null)}
      >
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
              setTabletInput(faceStore.tabletName());
              setConnectError('');
              setModalView('connect');
            }}
            className="w-full text-left px-4 py-3 text-sm font-medium text-slate-100 hover:bg-slate-800/80 transition-colors"
          >
            Conectar ao painel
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
                showToast('Apagar todos: use o painel na internet');
                return;
              }
              setModalView('confirmClear');
            }}
            className="w-full text-left px-4 py-3 text-sm font-medium text-red-400 hover:bg-slate-800/80 transition-colors"
          >
            Apagar todos os cadastros
          </button>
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
            {peopleList.map((name) => {
              const blocked = faceStore.isBlocked(name);
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => {
                    setSelectedPerson(name);
                    setModalView('personMenu');
                  }}
                  className="w-full text-left px-4 py-3 text-sm hover:bg-slate-800/80 transition-colors flex items-center justify-between gap-3"
                >
                  <span className="font-medium text-slate-100 truncate">
                    {name}
                  </span>
                  <span
                    className={`text-xs shrink-0 ${
                      blocked ? 'text-red-400' : 'text-emerald-400'
                    }`}
                  >
                    {blocked ? 'Bloqueado' : 'Ativo'}
                  </span>
                </button>
              );
            })}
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
                  startRegistration(selectedPerson);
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

      {/* Modal 9: Connect to Cloud Panel */}
      <Modal
        open={modalView === 'connect'}
        title="Conectar ao painel"
        onClose={() => setModalView('menu')}
        maxWidth="max-w-sm"
      >
        <form onSubmit={handleSaveTabletAndConnect} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="tablet-name"
              className="block text-sm text-slate-300 font-medium"
            >
              Nome deste terminal (ex: Entrada)
            </label>
            <input
              id="tablet-name"
              type="text"
              maxLength={80}
              value={tabletInput}
              onChange={(e) => setTabletInput(e.target.value)}
              placeholder="Entrada"
              className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>

          {user ? (
            <div className="p-3 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 space-y-1">
              <p className="font-medium text-emerald-400">
                Sincronizado com Firebase
              </p>
              <p className="truncate text-slate-400">{user.email}</p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1">
                <label
                  htmlFor="connect-email"
                  className="block text-xs text-slate-400"
                >
                  E-mail da conta
                </label>
                <input
                  id="connect-email"
                  type="email"
                  value={connectEmail}
                  onChange={(e) => setConnectEmail(e.target.value)}
                  placeholder="dma10facial@gmail.com"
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
              {user ? 'Salvar nome' : 'Conectar'}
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
    </div>
  );
}
