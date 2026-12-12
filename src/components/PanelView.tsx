import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import { signInWithEmailAndPassword, signInWithPopup } from 'firebase/auth';
import {
  CheckCircle2,
  Download,
  ImagePlus,
  LogIn,
  Search,
  Settings,
  ShieldAlert,
  Trash2,
  UserPlus,
} from 'lucide-react';
import {
  activeFirebaseConfig,
  auth,
  clearCustomFirebaseConfig,
  formatAuthError,
  googleProvider,
  parseFirebaseConfigText,
  saveCustomFirebaseConfig,
} from '../firebase';
import {
  deletePersonCloud,
  fetchLogsCloud,
  purgeOldLogsCloud,
  setPersonBlockedCloud,
  updatePersonDetailsCloud,
  upsertPersonCloud,
} from '../services/cloudSync';
import {
  captureCompressedPhoto,
  detectFacesFromMedia,
} from '../services/faceEngine';
import type { CloudLogEntry, CloudPerson } from '../types';
import { Modal } from './Modal';

interface PanelViewProps {
  user: User | null;
  authReady: boolean;
  cloudPeople: CloudPerson[];
  cloudError: string | null;
}

function ymd(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function fmtDate(ms: number): string {
  if (!ms) return '';
  return new Date(ms).toLocaleString('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'medium',
  });
}

export function PanelView({
  user,
  authReady,
  cloudPeople,
  cloudError,
}: PanelViewProps) {
  const [tab, setTab] = useState<'people' | 'logs'>('people');
  const [email, setEmail] = useState('dma10facial@gmail.com');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  // Optional custom firebaseConfig modal
  const [configModalOpen, setConfigModalOpen] = useState(false);
  const [configText, setConfigText] = useState('');
  const [configError, setConfigError] = useState('');

  // People state
  const [searchPeople, setSearchPeople] = useState('');
  const [actionError, setActionError] = useState('');

  // Create person modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCardNumber, setNewCardNumber] = useState('');
  const [newPhotoUrl, setNewPhotoUrl] = useState<string | undefined>(undefined);
  const [newEmbedding, setNewEmbedding] = useState<number[]>([]);
  const [photoStatus, setPhotoStatus] = useState('');
  const [createErr, setCreateErr] = useState('');
  const [creating, setCreating] = useState(false);

  // Edit person modal state
  const [editTarget, setEditTarget] = useState<CloudPerson | null>(null);
  const [editName, setEditName] = useState('');
  const [editCard, setEditCard] = useState('');
  const [editErr, setEditErr] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<CloudPerson | null>(null);

  // Logs state
  const [fromDate, setFromDate] = useState(() =>
    ymd(new Date(Date.now() - 6 * 86_400_000))
  );
  const [toDate, setToDate] = useState(() => ymd(new Date()));
  const [filterName, setFilterName] = useState('');
  const [filterEvent, setFilterEvent] = useState<'' | 'LIBERADO' | 'BLOQUEADO'>(
    ''
  );
  const [fetchedLogs, setFetchedLogs] = useState<CloudLogEntry[]>([]);
  const [logsLoaded, setLogsLoaded] = useState(false);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState('');
  const [keepDays, setKeepDays] = useState(90);
  const [confirmPurgeOpen, setConfirmPurgeOpen] = useState(false);
  const [purgeNotice, setPurgeNotice] = useState('');

  const handleEmailSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setSigningIn(true);
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err) {
      setLoginError(formatAuthError(err));
    } finally {
      setSigningIn(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setLoginError('');
    setSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setLoginError(formatAuthError(err));
    } finally {
      setSigningIn(false);
    }
  };

  const handleSaveCustomConfig = (e: React.FormEvent) => {
    e.preventDefault();
    const cfg = parseFirebaseConfigText(configText);
    if (!cfg) {
      setConfigError(
        'Nao consegui ler. Cole o bloco firebaseConfig completo com apiKey, authDomain e projectId.'
      );
      return;
    }
    saveCustomFirebaseConfig(cfg);
    window.location.reload();
  };

  const handleResetDefaultConfig = () => {
    clearCustomFirebaseConfig();
    window.location.reload();
  };

  const loadLogs = useCallback(async () => {
    if (!user) return;
    setLogsLoading(true);
    setLogsError('');
    try {
      const startMs = new Date(`${fromDate}T00:00:00`).getTime();
      const endMs = new Date(`${toDate}T23:59:59.999`).getTime();
      const rows = await fetchLogsCloud(user, startMs, endMs, 500);
      setFetchedLogs(rows);
      setLogsLoaded(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao buscar historico.';
      setLogsError(msg);
    } finally {
      setLogsLoading(false);
    }
  }, [user, fromDate, toDate]);

  useEffect(() => {
    if (user && tab === 'logs' && !logsLoaded) {
      void loadLogs();
    }
  }, [user, tab, logsLoaded, loadLogs]);

  const filteredPeople = useMemo(() => {
    const term = searchPeople.trim().toLowerCase();
    if (!term) return cloudPeople;
    return cloudPeople.filter(
      (p) =>
        p.name.toLowerCase().includes(term) ||
        p.cardNumber.toLowerCase().includes(term)
    );
  }, [cloudPeople, searchPeople]);

  const filteredLogs = useMemo(() => {
    const term = filterName.trim().toLowerCase();
    return fetchedLogs.filter(
      (r) =>
        (!term || r.name.toLowerCase().includes(term)) &&
        (!filterEvent || r.event === filterEvent)
    );
  }, [fetchedLogs, filterName, filterEvent]);

  const handleAdminPhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setPhotoStatus('Processando foto...');
    const img = new Image();
    img.src = URL.createObjectURL(file);
    img.onload = async () => {
      try {
        const compressed = captureCompressedPhoto(img, false, 240);
        setNewPhotoUrl(compressed);
        const faces = await detectFacesFromMedia(img);
        if (faces.length > 0) {
          const biggest = faces.reduce((prev, curr) =>
            curr.box.width > prev.box.width ? curr : prev
          );
          setNewEmbedding(biggest.descriptor);
          setPhotoStatus('Rosto detectado na foto e biometria extraida.');
        } else {
          setNewEmbedding([]);
          setPhotoStatus(
            'Foto salva sem biometria automatica (sera capturada no 1º acesso).'
          );
        }
      } catch {
        setNewEmbedding([]);
        setPhotoStatus('Foto carregada (biometria sera capturada no 1º acesso).');
      } finally {
        URL.revokeObjectURL(img.src);
      }
    };
  };

  const handleCreatePerson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const cleanName = newName.trim();
    const cleanCard = newCardNumber.trim();
    if (!cleanName) {
      setCreateErr('Informe o nome completo.');
      return;
    }
    if (!cleanCard) {
      setCreateErr('Informe o numero da carteirinha.');
      return;
    }
    if (
      cloudPeople.some(
        (p) => p.cardNumber.trim().toLowerCase() === cleanCard.toLowerCase()
      )
    ) {
      setCreateErr('Ja existe uma pessoa cadastrada com essa carteirinha.');
      return;
    }

    setCreateErr('');
    setCreating(true);
    try {
      await upsertPersonCloud(
        user,
        cleanName,
        newEmbedding,
        false,
        undefined,
        cleanCard,
        newPhotoUrl
      );
      setCreateOpen(false);
      setNewName('');
      setNewCardNumber('');
      setNewPhotoUrl(undefined);
      setNewEmbedding([]);
      setPhotoStatus('');
    } catch (err) {
      setCreateErr(
        err instanceof Error ? err.message : 'Erro ao cadastrar pessoa.'
      );
    } finally {
      setCreating(false);
    }
  };

  const handleToggleBlock = async (person: CloudPerson) => {
    setActionError('');
    try {
      await setPersonBlockedCloud(person.id, !person.blocked);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erro ao atualizar status.');
    }
  };

  const handleEditConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    const trimmedName = editName.trim();
    const trimmedCard = editCard.trim();
    if (!trimmedName) {
      setEditErr('Informe o nome.');
      return;
    }
    if (!trimmedCard) {
      setEditErr('Informe a carteirinha.');
      return;
    }
    if (
      cloudPeople.some(
        (p) =>
          p.id !== editTarget.id &&
          p.cardNumber.trim().toLowerCase() === trimmedCard.toLowerCase()
      )
    ) {
      setEditErr('Ja existe outra pessoa com essa carteirinha.');
      return;
    }
    try {
      await updatePersonDetailsCloud(editTarget.id, trimmedName, trimmedCard);
      setEditTarget(null);
    } catch (err) {
      setEditErr(err instanceof Error ? err.message : 'Erro ao atualizar.');
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    setActionError('');
    try {
      await deletePersonCloud(deleteTarget.id);
      setDeleteTarget(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erro ao apagar.');
      setDeleteTarget(null);
    }
  };

  const handleExportCsv = () => {
    const esc = (s: string) => `"${String(s).replace(/"/g, '""')}"`;
    const lines = ['Data e hora;Evento;Nome;Tablet'];
    for (const r of filteredLogs) {
      lines.push(
        [esc(fmtDate(r.time)), esc(r.event), esc(r.name), esc(r.tablet)].join(
          ';'
        )
      );
    }
    const blob = new Blob([`\ufeff${lines.join('\n')}`], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'acessos.csv';
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handlePurge = async () => {
    if (!user) return;
    setPurgeNotice('');
    try {
      const deleted = await purgeOldLogsCloud(user, keepDays);
      setConfirmPurgeOpen(false);
      setPurgeNotice(`${deleted} acesso(s) apagado(s).`);
      void loadLogs();
    } catch (err) {
      setConfirmPurgeOpen(false);
      setPurgeNotice(err instanceof Error ? err.message : 'Erro ao limpar acessos.');
    }
  };

  if (!authReady) {
    return (
      <div className="max-w-md mx-auto mt-12 p-6 bg-slate-900 border border-slate-800 rounded-xl text-center text-sm text-slate-400">
        Conectando ao Firebase ({activeFirebaseConfig.projectId})...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-md mx-auto mt-10 px-4">
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-xl font-semibold text-slate-100">
                Entrar no Painel
              </h2>
              <p className="text-xs font-mono-tabular text-slate-400">
                Projeto: {activeFirebaseConfig.projectId}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setConfigText('');
                setConfigError('');
                setConfigModalOpen(true);
              }}
              title="Trocar configuracao Firebase"
              className="p-2 rounded-lg border border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700 transition-colors"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleEmailSignIn} className="space-y-3.5">
            <div>
              <label
                htmlFor="panel-email"
                className="block text-xs text-slate-400 mb-1"
              >
                E-mail do administrador
              </label>
              <input
                id="panel-email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="dma10facial@gmail.com"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-slate-950 border border-slate-800 text-slate-100 focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label
                htmlFor="panel-password"
                className="block text-xs text-slate-400 mb-1"
              >
                Senha
              </label>
              <input
                id="panel-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Senha"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-slate-950 border border-slate-800 text-slate-100 focus:outline-none focus:border-blue-500"
              />
            </div>

            {loginError && (
              <p className="text-sm text-red-400 bg-red-950/40 border border-red-900/60 rounded-lg px-3.5 py-2.5">
                {loginError}
              </p>
            )}

            <button
              type="submit"
              disabled={signingIn}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors disabled:opacity-60"
            >
              <LogIn className="w-4 h-4" />
              {signingIn ? 'Entrando...' : 'Entrar'}
            </button>
          </form>

          <div className="pt-2 border-t border-slate-800">
            <button
              type="button"
              disabled={signingIn}
              onClick={() => void handleGoogleSignIn()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors disabled:opacity-60"
            >
              Entrar com Google
            </button>
          </div>
        </div>

        <Modal
          open={configModalOpen}
          title="Configuracao Firebase"
          onClose={() => setConfigModalOpen(false)}
        >
          <form onSubmit={handleSaveCustomConfig} className="space-y-4">
            <p className="text-xs text-slate-400">
              Conectado atualmente a{' '}
              <span className="font-mono-tabular text-slate-200">
                {activeFirebaseConfig.projectId}
              </span>
              . Cole outro bloco firebaseConfig se desejar trocar neste navegador.
            </p>
            <textarea
              rows={7}
              spellCheck={false}
              value={configText}
              onChange={(e) => setConfigText(e.target.value)}
              placeholder={'apiKey: "...",\nauthDomain: "...",\nprojectId: "...",'}
              className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-slate-950 border border-slate-800 text-slate-100 focus:outline-none focus:border-blue-500"
            />
            {configError && (
              <p className="text-sm text-red-400">{configError}</p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={handleResetDefaultConfig}
                className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 mr-auto"
              >
                Restaurar padrao
              </button>
              <button
                type="button"
                onClick={() => setConfigModalOpen(false)}
                className="px-3.5 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-3.5 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white"
              >
                Salvar
              </button>
            </div>
          </form>
        </Modal>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Segmented Tabs */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
          <button
            type="button"
            onClick={() => setTab('people')}
            className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              tab === 'people'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Pessoas
          </button>
          <button
            type="button"
            onClick={() => setTab('logs')}
            className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              tab === 'logs'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Historico
          </button>
        </div>
        <span className="text-xs text-slate-400 truncate max-w-xs">
          {user.email} · {activeFirebaseConfig.projectId}
        </span>
      </div>

      {/* People Tab */}
      {tab === 'people' && (
        <section className="bg-slate-900 border border-slate-800 rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-slate-100">
                Pessoas cadastradas
              </h2>
              <p className="text-sm text-slate-400">
                Cadastre nome e carteirinha para liberar o Primeiro Acesso na
                catraca, ou anexe uma foto para testes.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setNewName('');
                setNewCardNumber('');
                setNewPhotoUrl(undefined);
                setNewEmbedding([]);
                setPhotoStatus('');
                setCreateErr('');
                setCreateOpen(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0"
            >
              <UserPlus className="w-4 h-4" />
              Cadastrar pessoa
            </button>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchPeople}
              onChange={(e) => setSearchPeople(e.target.value)}
              placeholder="Buscar por nome ou carteirinha"
              className="w-full pl-10 pr-4 py-2.5 text-sm rounded-lg bg-slate-950 border border-slate-800 text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>

          {cloudError && (
            <p className="text-sm text-red-400">
              Sem permissao ou sem conexao ({cloudError}). Confira se entrou com
              o e-mail do administrador.
            </p>
          )}
          {actionError && <p className="text-sm text-red-400">{actionError}</p>}

          <p className="text-xs text-slate-400 font-mono-tabular">
            {cloudPeople.length} pessoa(s) cadastrada(s)
            {searchPeople.trim()
              ? ` · mostrando ${filteredPeople.length}`
              : ''}
          </p>

          {filteredPeople.length === 0 ? (
            <div className="py-8 text-center border-t border-slate-800 text-sm text-slate-400">
              Ninguem para mostrar.
            </div>
          ) : (
            <div className="divide-y divide-slate-800 border-t border-slate-800">
              {filteredPeople.map((person) => (
                <div
                  key={person.id}
                  className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    {person.photoDataUrl ? (
                      <img
                        src={person.photoDataUrl}
                        alt={person.name}
                        className="w-11 h-11 rounded-lg object-cover border border-slate-700 shrink-0"
                      />
                    ) : (
                      <div className="w-11 h-11 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center text-sm font-semibold text-slate-300 shrink-0">
                        {person.name.slice(0, 2).toUpperCase()}
                      </div>
                    )}

                    <div className="min-w-0 space-y-0.5">
                      <div className="font-semibold text-slate-100 truncate">
                        {person.name}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        {person.cardNumber && (
                          <>
                            <span className="font-mono-tabular text-slate-300">
                              Carteirinha {person.cardNumber}
                            </span>
                            <span aria-hidden="true">·</span>
                          </>
                        )}
                        <span
                          className={`inline-flex items-center gap-1 font-medium ${
                            person.blocked ? 'text-red-400' : 'text-emerald-400'
                          }`}
                        >
                          {person.blocked ? (
                            <ShieldAlert className="w-3.5 h-3.5" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          )}
                          {person.blocked ? 'Bloqueado' : 'Ativo'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {person.embedding.length > 0
                            ? 'Biometria cadastrada'
                            : 'Aguardando 1º acesso'}
                        </span>
                        {person.updatedAt > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">
                              Atualizado {fmtDate(person.updatedAt)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleToggleBlock(person)}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 text-slate-200 hover:border-blue-500 hover:bg-slate-800 transition-colors whitespace-nowrap"
                    >
                      {person.blocked ? 'Desbloquear' : 'Bloquear'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditTarget(person);
                        setEditName(person.name);
                        setEditCard(person.cardNumber);
                        setEditErr('');
                      }}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 text-slate-200 hover:border-blue-500 hover:bg-slate-800 transition-colors whitespace-nowrap"
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(person)}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 text-red-400 hover:border-red-500 hover:bg-red-950/30 transition-colors whitespace-nowrap"
                    >
                      Apagar
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Logs Tab */}
      {tab === 'logs' && (
        <div className="space-y-6">
          <section className="bg-slate-900 border border-slate-800 rounded-xl p-5 sm:p-6 space-y-4">
            <h2 className="text-lg font-semibold text-slate-100">
              Historico de acessos
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
              <div>
                <label className="block text-xs text-slate-400 mb-1">De</label>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg bg-slate-950 border border-slate-800 text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Ate</label>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg bg-slate-950 border border-slate-800 text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Pessoa
                </label>
                <input
                  type="search"
                  value={filterName}
                  onChange={(e) => setFilterName(e.target.value)}
                  placeholder="Nome (opcional)"
                  className="w-full px-3 py-2 text-sm rounded-lg bg-slate-950 border border-slate-800 text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Evento
                </label>
                <select
                  value={filterEvent}
                  onChange={(e) =>
                    setFilterEvent(
                      e.target.value as '' | 'LIBERADO' | 'BLOQUEADO'
                    )
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg bg-slate-950 border border-slate-800 text-slate-100 focus:outline-none focus:border-blue-500"
                >
                  <option value="">Todos os eventos</option>
                  <option value="LIBERADO">Liberado</option>
                  <option value="BLOQUEADO">Bloqueado</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadLogs()}
                  disabled={logsLoading}
                  className="flex-1 px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap"
                >
                  {logsLoading ? 'Buscando...' : 'Buscar'}
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={filteredLogs.length === 0}
                  title="Baixar CSV"
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  CSV
                </button>
              </div>
            </div>

            {logsError && <p className="text-sm text-red-400">{logsError}</p>}

            <p className="text-xs text-slate-400 font-mono-tabular">
              {filteredLogs.length} acesso(s)
              {fetchedLogs.length >= 500
                ? ' · mostrando os 500 mais recentes do periodo'
                : ''}
            </p>

            {filteredLogs.length === 0 ? (
              <div className="py-8 text-center border-t border-slate-800 text-sm text-slate-400">
                Nenhum acesso nesse filtro.
              </div>
            ) : (
              <div className="overflow-x-auto border-t border-slate-800">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-800 text-xs text-slate-400">
                      <th className="py-2.5 pr-4 font-medium">Data e hora</th>
                      <th className="py-2.5 pr-4 font-medium">Evento</th>
                      <th className="py-2.5 pr-4 font-medium">Nome</th>
                      <th className="py-2.5 font-medium text-right">
                        Terminal
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {filteredLogs.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-800/30">
                        <td className="py-2.5 pr-4 font-mono-tabular text-xs text-slate-300 whitespace-nowrap">
                          {fmtDate(row.time)}
                        </td>
                        <td className="py-2.5 pr-4 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 text-xs font-medium ${
                              row.event === 'LIBERADO'
                                ? 'text-emerald-400'
                                : 'text-red-400'
                            }`}
                          >
                            {row.event === 'LIBERADO' ? (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            ) : (
                              <ShieldAlert className="w-3.5 h-3.5" />
                            )}
                            {row.event}
                          </span>
                        </td>
                        <td className="py-2.5 pr-4 font-medium text-slate-100">
                          {row.name}
                        </td>
                        <td className="py-2.5 text-right text-xs text-slate-400">
                          {row.tablet}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Purge Old Logs */}
          <section className="bg-slate-900 border border-slate-800 rounded-xl p-5 sm:p-6 space-y-3">
            <h2 className="text-base font-semibold text-slate-100">
              Limpar acessos antigos
            </h2>
            <p className="text-sm text-slate-400">
              Apaga do banco os acessos mais antigos que o numero de dias
              escolhido.
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-40">
                <label className="block text-xs text-slate-400 mb-1">
                  Dias a manter
                </label>
                <input
                  type="number"
                  min={1}
                  value={keepDays}
                  onChange={(e) =>
                    setKeepDays(Math.max(1, Number(e.target.value) || 90))
                  }
                  className="w-full px-3 py-2 text-sm font-mono-tabular rounded-lg bg-slate-950 border border-slate-800 text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
              <button
                type="button"
                onClick={() => setConfirmPurgeOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg border border-red-800/70 text-red-400 hover:bg-red-950/40 transition-colors whitespace-nowrap"
              >
                <Trash2 className="w-4 h-4" />
                Apagar antigos
              </button>
              {purgeNotice && (
                <span className="text-sm text-slate-300">{purgeNotice}</span>
              )}
            </div>
          </section>
        </div>
      )}

      {/* Create Person Modal */}
      <Modal
        open={createOpen}
        title="Cadastrar pessoa no sistema"
        onClose={() => setCreateOpen(false)}
      >
        <form onSubmit={handleCreatePerson} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="new-person-name"
              className="block text-xs text-slate-400"
            >
              Nome completo
            </label>
            <input
              id="new-person-name"
              type="text"
              autoFocus
              required
              maxLength={120}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Ex: Joao Silva"
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="new-person-card"
              className="block text-xs text-slate-400"
            >
              Numero da carteirinha
            </label>
            <input
              id="new-person-card"
              type="text"
              required
              maxLength={60}
              value={newCardNumber}
              onChange={(e) => setNewCardNumber(e.target.value)}
              placeholder="Ex: 10245"
              className="w-full px-3.5 py-2.5 text-sm font-mono-tabular rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="space-y-2">
            <span className="block text-xs text-slate-400">
              Foto para testes (opcional — se vazio, a foto e tirada no Primeiro
              Acesso na catraca)
            </span>
            <div className="flex items-center gap-3">
              {newPhotoUrl && (
                <img
                  src={newPhotoUrl}
                  alt="Pre-visualizacao"
                  className="w-14 h-14 rounded-lg object-cover border border-slate-700 shrink-0"
                />
              )}
              <label className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 cursor-pointer transition-colors">
                <ImagePlus className="w-4 h-4" />
                {newPhotoUrl ? 'Trocar foto' : 'Selecionar foto'}
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handleAdminPhotoChange}
                />
              </label>
            </div>
            {photoStatus && (
              <p className="text-xs text-slate-300">{photoStatus}</p>
            )}
          </div>

          {createErr && <p className="text-sm text-red-400">{createErr}</p>}

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={creating}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors disabled:opacity-60"
            >
              {creating ? 'Salvando...' : 'Salvar cadastro'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Person Modal */}
      <Modal
        open={editTarget !== null}
        title={`Editar ${editTarget?.name || ''}`}
        onClose={() => setEditTarget(null)}
        maxWidth="max-w-sm"
      >
        <form onSubmit={handleEditConfirm} className="space-y-4">
          <div className="space-y-1.5">
            <label className="block text-xs text-slate-400">Nome</label>
            <input
              type="text"
              autoFocus
              maxLength={120}
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs text-slate-400">Carteirinha</label>
            <input
              type="text"
              maxLength={60}
              value={editCard}
              onChange={(e) => setEditCard(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm font-mono-tabular rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>
          {editErr && <p className="text-sm text-red-400">{editErr}</p>}
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setEditTarget(null)}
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

      {/* Delete Person Confirmation Modal */}
      <Modal
        open={deleteTarget !== null}
        title={`Apagar ${deleteTarget?.name || ''}?`}
        onClose={() => setDeleteTarget(null)}
        maxWidth="max-w-sm"
      >
        <p className="text-sm text-slate-300 mb-4">
          O terminal deixa de reconhecer esta pessoa imediatamente.
        </p>
        <div className="flex justify-end gap-2.5">
          <button
            type="button"
            onClick={() => setDeleteTarget(null)}
            className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void handleDeleteConfirm()}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-red-600 hover:bg-red-500 text-white transition-colors"
          >
            Apagar
          </button>
        </div>
      </Modal>

      {/* Purge Old Logs Confirmation Modal */}
      <Modal
        open={confirmPurgeOpen}
        title="Apagar acessos antigos?"
        onClose={() => setConfirmPurgeOpen(false)}
        maxWidth="max-w-sm"
      >
        <p className="text-sm text-slate-300 mb-4">
          Apagar para sempre todos os acessos com mais de {keepDays} dias?
        </p>
        <div className="flex justify-end gap-2.5">
          <button
            type="button"
            onClick={() => setConfirmPurgeOpen(false)}
            className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void handlePurge()}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-red-600 hover:bg-red-500 text-white transition-colors"
          >
            Apagar
          </button>
        </div>
      </Modal>
    </div>
  );
}
