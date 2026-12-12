import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { ErrorBoundary } from './components/ErrorBoundary';
import { KioskView } from './components/KioskView';
import { PanelView } from './components/PanelView';
import { auth } from './firebase';
import { subscribePeople } from './services/cloudSync';
import type { CloudPerson } from './types';

function detectAppMode(): { isKioskOnly: boolean; initialView: 'kiosk' | 'panel' } {
  if (typeof window === 'undefined') {
    return { isKioskOnly: false, initialView: 'kiosk' };
  }
  const params = new URLSearchParams(window.location.search);
  const path = window.location.pathname.toLowerCase();
  const isCapacitorNative = Boolean(
    (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
      .Capacitor?.isNativePlatform?.()
  );
  const isKioskOnly =
    import.meta.env.VITE_APP_MODE === 'kiosk' ||
    isCapacitorNative ||
    params.get('modo') === 'catraca' ||
    path === '/catraca';

  const initialView =
    !isKioskOnly && (params.get('modo') === 'painel' || path === '/painel')
      ? 'panel'
      : 'kiosk';

  return { isKioskOnly, initialView };
}

function AppContent() {
  const [{ isKioskOnly, initialView }] = useState(() => detectAppMode());
  const [view, setView] = useState<'kiosk' | 'panel'>(initialView);
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [cloudPeople, setCloudPeople] = useState<CloudPerson[]>([]);
  const [cloudError, setCloudError] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setCloudPeople([]);
        setCloudError(null);
      }
    });
    return unsub;
  }, []);

  // Only keep real-time listener active when viewing the Web Admin Panel
  // to avoid unnecessary Firestore reads on the turnstile tablets.
  useEffect(() => {
    if (isKioskOnly || view !== 'panel' || !authReady || !user) return;
    const unsub = subscribePeople(
      user,
      (people) => {
        setCloudPeople(people);
        setCloudError(null);
      },
      (msg) => {
        setCloudError(msg);
      }
    );
    return unsub;
  }, [isKioskOnly, view, authReady, user]);

  const handlePrimaryAuthAction = async () => {
    if (user) {
      await signOut(auth);
    } else {
      setView('panel');
    }
  };

  if (isKioskOnly) {
    return (
      <div className="h-screen w-screen bg-slate-950 text-slate-100 overflow-hidden">
        <KioskView user={user} fullscreen />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Web Top Bar (shown only in browser mode, hidden in Kiosk/APK) */}
      <header className="h-14 px-4 sm:px-6 bg-slate-950 border-b border-slate-800/90 flex items-center justify-between gap-8 shrink-0">
        <span className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
          Catraca Facial
        </span>

        <nav
          aria-label="Navegacao principal"
          className="flex items-center gap-6 text-sm font-medium"
        >
          <button
            type="button"
            onClick={() => setView('kiosk')}
            className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
              view === 'kiosk'
                ? 'text-white border-blue-500'
                : 'text-slate-400 border-transparent hover:text-slate-200'
            }`}
          >
            Catraca
          </button>
          <button
            type="button"
            onClick={() => setView('panel')}
            className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
              view === 'panel'
                ? 'text-white border-blue-500'
                : 'text-slate-400 border-transparent hover:text-slate-200'
            }`}
          >
            Painel Web
          </button>
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            onClick={() => void handlePrimaryAuthAction()}
            className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-100 transition-colors whitespace-nowrap shrink-0"
          >
            {user ? 'Sair' : 'Entrar no painel'}
          </button>
        </div>
      </header>

      <main className="flex-1">
        {view === 'kiosk' ? (
          <KioskView user={user} />
        ) : (
          <PanelView
            user={user}
            authReady={authReady}
            cloudPeople={cloudPeople}
            cloudError={cloudError}
          />
        )}
      </main>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
