import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { ErrorBoundary } from './components/ErrorBoundary';
import { KioskView } from './components/KioskView';
import { PanelView } from './components/PanelView';
import { auth } from './firebase';
import { subscribePeople } from './services/cloudSync';
import type { CloudPerson } from './types';

function AppContent() {
  const [view, setView] = useState<'kiosk' | 'panel'>('kiosk');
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

  useEffect(() => {
    if (!authReady || !user) return;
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
  }, [authReady, user]);

  const cloudStatus = !user
    ? 'Painel: nao conectado'
    : cloudError
      ? 'Painel: erro de sincronizacao'
      : `Painel: conectado (${cloudPeople.length} pessoas)`;

  const handlePrimaryAuthAction = async () => {
    if (user) {
      await signOut(auth);
    } else {
      setView('panel');
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Three-Zone Top Bar */}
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
            Painel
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
          <KioskView
            user={user}
            cloudPeople={cloudPeople}
            cloudStatus={cloudStatus}
          />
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
