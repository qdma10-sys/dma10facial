import { initializeApp, type FirebaseOptions } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';

export const DEFAULT_FIREBASE_CONFIG: FirebaseOptions & { measurementId?: string } = {
  apiKey: 'AIzaSyA2JY-RRy0QoBcE6DqloCJXKWEt5t1v-Bo',
  authDomain: 'dma10facial-18344.firebaseapp.com',
  projectId: 'dma10facial-18344',
  storageBucket: 'dma10facial-18344.firebasestorage.app',
  messagingSenderId: '504014427512',
  appId: '1:504014427512:web:eb59e98aeed210d0be248d',
  measurementId: 'G-HF7XNTHP9T',
};

const CUSTOM_CFG_KEY = 'painel_firebase_config';

export function parseFirebaseConfigText(text: string): FirebaseOptions | null {
  const cfg: Record<string, string> = {};
  const re = /["']?([A-Za-z]+)["']?\s*:\s*["']([^"']*)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    cfg[m[1]] = m[2];
  }
  if (!cfg.apiKey || !cfg.projectId || !cfg.authDomain) return null;
  return cfg as FirebaseOptions;
}

export function loadActiveFirebaseConfig(): FirebaseOptions {
  try {
    const raw = localStorage.getItem(CUSTOM_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as FirebaseOptions;
      if (parsed && parsed.apiKey && parsed.projectId && parsed.authDomain) {
        return parsed;
      }
    }
  } catch {
    // ignore invalid custom config
  }
  return DEFAULT_FIREBASE_CONFIG;
}

export function saveCustomFirebaseConfig(cfg: FirebaseOptions): void {
  try {
    localStorage.setItem(CUSTOM_CFG_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage errors
  }
}

export function clearCustomFirebaseConfig(): void {
  try {
    localStorage.removeItem(CUSTOM_CFG_KEY);
  } catch {
    // ignore storage errors
  }
}

export const activeFirebaseConfig = loadActiveFirebaseConfig();
const app = initializeApp(activeFirebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function formatAuthError(err: unknown): string {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err || '');

  if (
    code.includes('invalid-credential') ||
    code.includes('wrong-password') ||
    code.includes('user-not-found') ||
    code.includes('invalid-email')
  ) {
    return 'E-mail ou senha incorretos.';
  }
  if (code.includes('too-many-requests')) {
    return 'Muitas tentativas. Espere alguns minutos.';
  }
  if (code.includes('network')) {
    return 'Sem internet.';
  }
  if (code.includes('api-key')) {
    return 'Chave de API invalida. Confira a configuracao.';
  }
  if (code.includes('popup-closed-by-user')) {
    return 'Login com Google cancelado.';
  }
  return `Nao foi possivel entrar (${code || msg || 'erro'}).`;
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Verifique a configuracao do Firebase: cliente offline.');
    }
  }
}

void testConnection();
