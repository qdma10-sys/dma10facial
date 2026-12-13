import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import { signInWithEmailAndPassword, signInWithPopup } from 'firebase/auth';
import {
  CheckCircle2,
  Download,
  FileSpreadsheet,
  ImagePlus,
  LogIn,
  MapPin,
  MonitorSmartphone,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Trash2,
  Upload,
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
  batchImportPeopleCloud,
  deletePersonCloud,
  deleteTerminalCloud,
  fetchLogsCloud,
  fetchTerminalsCloud,
  purgeOldLogsCloud,
  saveTerminalCloud,
  setPersonBlockedCloud,
  updatePersonDetailsCloud,
  upsertPersonCloud,
} from '../services/cloudSync';
import {
  captureCompressedPhoto,
  detectFacesFromMedia,
} from '../services/faceEngine';
import type { CloudLogEntry, CloudPerson, TerminalInfo } from '../types';
import { Modal } from './Modal';

const KIOSK_CONFIRM_EMAIL = 'catraca@dma10facial.com.br';
const DEFAULT_LISTS = ['Geral', 'Alunos', 'Funcionarios', 'Visitantes'];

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

interface ParsedCsvRow {
  name: string;
  cardNumber: string;
  listName: string;
  blocked: boolean;
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

function parsePeopleCsv(text: string): {
  rows: ParsedCsvRow[];
  skipped: number;
} {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return { rows: [], skipped: 0 };

  const delimiter = lines[0].includes(';') ? ';' : ',';
  const firstCols = splitCsvLine(lines[0], delimiter).map((c) =>
    c
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
  );

  const nameAliases = new Set(['nome', 'name', 'aluno', 'usuario', 'pessoa']);
  const cardAliases = new Set([
    'carteirinha',
    'cartao',
    'matricula',
    'cardnumber',
    'card',
    'numero',
    'id',
  ]);
  const blockedAliases = new Set(['bloqueado', 'blocked', 'status']);
  const listAliases = new Set([
    'lista',
    'list',
    'listname',
    'grupo',
    'turma',
    'categoria',
  ]);

  let nameIdx = firstCols.findIndex((c) => nameAliases.has(c));
  let cardIdx = firstCols.findIndex((c) => cardAliases.has(c));
  let listIdx = firstCols.findIndex((c) => listAliases.has(c));
  let blockedIdx = firstCols.findIndex((c) => blockedAliases.has(c));

  const hasHeader = nameIdx !== -1 || cardIdx !== -1;
  if (!hasHeader) {
    nameIdx = 0;
    cardIdx = 1;
    listIdx = -1;
    blockedIdx = 2;
  } else {
    if (nameIdx === -1) nameIdx = 0;
    if (cardIdx === -1) cardIdx = 1;
  }

  const startLine = hasHeader ? 1 : 0;
  const deduped = new Map<string, ParsedCsvRow>();
  let skipped = 0;

  for (let i = startLine; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i], delimiter);
    const name = (cols[nameIdx] || '').trim().slice(0, 120);
    const cardNumber = (cols[cardIdx] || '').trim().slice(0, 60);
    if (!name || !cardNumber) {
      skipped++;
      continue;
    }
    const listName =
      listIdx >= 0 && (cols[listIdx] || '').trim()
        ? (cols[listIdx] || '').trim().slice(0, 60)
        : 'Geral';
    const rawBlocked =
      blockedIdx >= 0 ? (cols[blockedIdx] || '').trim().toLowerCase() : '';
    const blocked =
      rawBlocked === 'sim' ||
      rawBlocked === 's' ||
      rawBlocked === 'true' ||
      rawBlocked === '1' ||
      rawBlocked === 'bloqueado';

    deduped.set(cardNumber.toLowerCase(), {
      name,
      cardNumber,
      listName,
      blocked,
    });
  }

  return { rows: Array.from(deduped.values()), skipped };
}

export function PanelView({
  user,
  authReady,
  cloudPeople,
  cloudError,
}: PanelViewProps) {
  const [tab, setTab] = useState<'people' | 'logs' | 'terminals'>('people');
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
  const [newListName, setNewListName] = useState('Geral');
  const [newPhotoUrl, setNewPhotoUrl] = useState<string | undefined>(undefined);
  const [newEmbedding, setNewEmbedding] = useState<number[]>([]);
  const [photoStatus, setPhotoStatus] = useState('');
  const [createErr, setCreateErr] = useState('');
  const [creating, setCreating] = useState(false);

  // CSV batch import state
  const [importOpen, setImportOpen] = useState(false);
  const [importRows, setImportRows] = useState<ParsedCsvRow[]>([]);
  const [importSkipped, setImportSkipped] = useState(0);
  const [importFileName, setImportFileName] = useState('');
  const [importError, setImportError] = useState('');
  const [importResult, setImportResult] = useState('');
  const [importing, setImporting] = useState(false);

  // Edit person modal state
  const [editTarget, setEditTarget] = useState<CloudPerson | null>(null);
  const [editName, setEditName] = useState('');
  const [editCard, setEditCard] = useState('');
  const [editListName, setEditListName] = useState('Geral');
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
  const [filterTablet, setFilterTablet] = useState('');
  const [fetchedLogs, setFetchedLogs] = useState<CloudLogEntry[]>([]);
  const [logsLoaded, setLogsLoaded] = useState(false);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState('');
  const [keepDays, setKeepDays] = useState(90);
  const [confirmPurgeOpen, setConfirmPurgeOpen] = useState(false);
  const [purgeNotice, setPurgeNotice] = useState('');

  // Terminals state
  const [terminals, setTerminals] = useState<TerminalInfo[]>([]);
  const [terminalsLoaded, setTerminalsLoaded] = useState(false);
  const [terminalsLoading, setTerminalsLoading] = useState(false);
  const [terminalsError, setTerminalsError] = useState('');
  const [terminalsFallbackNotice, setTerminalsFallbackNotice] = useState(false);

  // Create / Edit / Delete terminal modal state
  const [terminalModalOpen, setTerminalModalOpen] = useState(false);
  const [editingTerminalId, setEditingTerminalId] = useState<string | undefined>(
    undefined
  );
  const [termNumber, setTermNumber] = useState('01');
  const [termName, setTermName] = useState('Catraca 01');
  const [termLocation, setTermLocation] = useState('');
  const [termListName, setTermListName] = useState('Todas');
  const [termCustomList, setTermCustomList] = useState('');
  const [termFormError, setTermFormError] = useState('');
  const [savingTerminal, setSavingTerminal] = useState(false);
  const [deleteTerminalTarget, setDeleteTerminalTarget] =
    useState<TerminalInfo | null>(null);
  const [deletingTerminal, setDeletingTerminal] = useState(false);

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

  const loadTerminals = useCallback(async () => {
    if (!user) return;
    setTerminalsLoading(true);
    setTerminalsError('');
    try {
      const { terminals: rows, fromLogsFallback } = await fetchTerminalsCloud();
      setTerminals(rows);
      setTerminalsFallbackNotice(fromLogsFallback);
      setTerminalsLoaded(true);
    } catch (err) {
      setTerminalsError(
        err instanceof Error ? err.message : 'Erro ao buscar catracas.'
      );
    } finally {
      setTerminalsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user && tab === 'logs' && !logsLoaded) {
      void loadLogs();
    }
    if (user && tab === 'terminals' && !terminalsLoaded) {
      void loadTerminals();
    }
  }, [user, tab, logsLoaded, loadLogs, terminalsLoaded, loadTerminals]);

  const availableLists = useMemo(() => {
    const set = new Set<string>(DEFAULT_LISTS);
    for (const p of cloudPeople) {
      if (p.listName && p.listName.trim()) {
        set.add(p.listName.trim());
      }
    }
    for (const t of terminals) {
      if (t.listName && t.listName.trim() && t.listName !== 'Todas') {
        set.add(t.listName.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [cloudPeople, terminals]);

  const filteredPeople = useMemo(() => {
    const term = searchPeople.trim().toLowerCase();
    if (!term) return cloudPeople;
    return cloudPeople.filter(
      (p) =>
        p.name.toLowerCase().includes(term) ||
        p.cardNumber.toLowerCase().includes(term) ||
        (p.listName || '').toLowerCase().includes(term)
    );
  }, [cloudPeople, searchPeople]);

  const tabletOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of fetchedLogs) {
      if (r.tablet) set.add(r.tablet);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [fetchedLogs]);

  const filteredLogs = useMemo(() => {
    const term = filterName.trim().toLowerCase();
    return fetchedLogs.filter(
      (r) =>
        (!term || r.name.toLowerCase().includes(term)) &&
        (!filterEvent || r.event === filterEvent) &&
        (!filterTablet || r.tablet === filterTablet)
    );
  }, [fetchedLogs, filterName, filterEvent, filterTablet]);

  const openCreateTerminalModal = () => {
    const numericMax = terminals.reduce((max, t) => {
      const n = Number.parseInt(t.number, 10);
      return Number.isFinite(n) && n > max ? n : max;
    }, 0);
    const nextNum = String(numericMax + 1).padStart(2, '0');
    setEditingTerminalId(undefined);
    setTermNumber(nextNum);
    setTermName(`Catraca ${nextNum}`);
    setTermLocation('');
    setTermListName('Todas');
    setTermCustomList('');
    setTermFormError('');
    setTerminalModalOpen(true);
  };

  const openEditTerminalModal = (term: TerminalInfo) => {
    setEditingTerminalId(term.id);
    setTermNumber(term.number);
    setTermName(term.name);
    setTermLocation(term.location);
    const listVal = term.listName || 'Todas';
    if (listVal !== 'Todas' && !availableLists.includes(listVal)) {
      setTermListName('__custom__');
      setTermCustomList(listVal);
    } else {
      setTermListName(listVal);
      setTermCustomList('');
    }
    setTermFormError('');
    setTerminalModalOpen(true);
  };

  const handleSaveTerminal = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanNum = termNumber.trim();
    const cleanName = termName.trim();
    const cleanLocation = termLocation.trim();
    const chosenList =
      termListName === '__custom__'
        ? termCustomList.trim() || 'Todas'
        : termListName;

    if (!cleanNum) {
      setTermFormError('Informe o numero da catraca.');
      return;
    }
    if (!cleanName) {
      setTermFormError('Informe o nome da catraca.');
      return;
    }
    if (!cleanLocation) {
      setTermFormError('Informe o local da catraca.');
      return;
    }
    if (
      terminals.some(
        (t) =>
          t.id !== editingTerminalId &&
          t.number.trim().toLowerCase() === cleanNum.toLowerCase()
      )
    ) {
      setTermFormError('Ja existe outra catraca com esse numero.');
      return;
    }

    setTermFormError('');
    setSavingTerminal(true);
    try {
      await saveTerminalCloud({
        id: editingTerminalId,
        number: cleanNum,
        name: cleanName,
        location: cleanLocation,
        listName: chosenList,
      });
      setTerminalModalOpen(false);
      await loadTerminals();
    } catch (err) {
      setTermFormError(
        err instanceof Error ? err.message : 'Erro ao salvar catraca.'
      );
    } finally {
      setSavingTerminal(false);
    }
  };

  const handleConfirmDeleteTerminal = async () => {
    if (!deleteTerminalTarget) return;
    setDeletingTerminal(true);
    setTerminalsError('');
    try {
      await deleteTerminalCloud(deleteTerminalTarget);
      setDeleteTerminalTarget(null);
      await loadTerminals();
    } catch (err) {
      setTerminalsError(
        err instanceof Error ? err.message : 'Erro ao excluir catraca.'
      );
      setDeleteTerminalTarget(null);
    } finally {
      setDeletingTerminal(false);
    }
  };

  const handleAdminPhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setPhotoStatus('Processando foto...');
    const img = new Image();
    img.src = URL.createObjectURL(file);
    img.onload = async () => {
      try {
        const compressed = captureCompressedPhoto(img, false);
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
        newPhotoUrl,
        newListName.trim() || 'Geral'
      );
      setCreateOpen(false);
      setNewName('');
      setNewCardNumber('');
      setNewListName('Geral');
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

  const handleDownloadCsvTemplate = () => {
    const csv = [
      'nome;carteirinha;lista;bloqueado',
      'Maria Oliveira;1001;Geral;nao',
      'Carlos Santos;1002;Alunos;nao',
    ].join('\n');
    const blob = new Blob([`\ufeff${csv}`], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'modelo_pessoas_catraca.csv';
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleImportCsvFile = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportError('');
    setImportResult('');
    setImportFileName(file.name);
    try {
      const text = await file.text();
      const parsed = parsePeopleCsv(text);
      setImportRows(parsed.rows);
      setImportSkipped(parsed.skipped);
      if (parsed.rows.length === 0) {
        setImportError(
          'Nenhuma linha valida encontrada. Confira as colunas nome e carteirinha.'
        );
      }
    } catch {
      setImportError('Erro ao ler o arquivo CSV.');
    }
  };

  const handleConfirmImport = async () => {
    if (!user || importRows.length === 0) return;
    setImporting(true);
    setImportError('');
    try {
      const res = await batchImportPeopleCloud(importRows, cloudPeople);
      setImportResult(
        `Concluido: ${res.imported} cadastrado(s), ${res.updated} atualizado(s).`
      );
      setImportRows([]);
      setImportFileName('');
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'Erro ao importar planilha.'
      );
    } finally {
      setImporting(false);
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
      await updatePersonDetailsCloud(
        editTarget.id,
        trimmedName,
        trimmedCard,
        editListName.trim() || 'Geral'
      );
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
          <button
            type="button"
            onClick={() => setTab('terminals')}
            className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              tab === 'terminals'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Catracas
          </button>
        </div>
        <span className="text-xs text-slate-400 truncate max-w-sm">
          {tab === 'terminals' ? KIOSK_CONFIRM_EMAIL : user.email} ·{' '}
          {activeFirebaseConfig.projectId}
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
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setImportRows([]);
                  setImportSkipped(0);
                  setImportFileName('');
                  setImportError('');
                  setImportResult('');
                  setImportOpen(true);
                }}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-4 h-4" />
                Importar planilha
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewName('');
                  setNewCardNumber('');
                  setNewListName('Geral');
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
                        <span>Lista: {person.listName || 'Geral'}</span>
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
                        setEditListName(person.listName || 'Geral');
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

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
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
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Catraca
                </label>
                <select
                  value={filterTablet}
                  onChange={(e) => setFilterTablet(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg bg-slate-950 border border-slate-800 text-slate-100 focus:outline-none focus:border-blue-500"
                >
                  <option value="">Todas as catracas</option>
                  {tabletOptions.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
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

      {/* Terminals / Catracas Tab */}
      {tab === 'terminals' && (
        <section className="bg-slate-900 border border-slate-800 rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-slate-100">
                Catracas configuradas
              </h2>
              <p className="text-sm text-slate-400">
                Crie cada catraca com numero, nome, local e lista de cadastro.
                Na catraca, confirme com o e-mail{' '}
                <span className="font-mono-tabular text-slate-200">
                  {KIOSK_CONFIRM_EMAIL}
                </span>
                .
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={terminalsLoading}
                onClick={() => void loadTerminals()}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw
                  className={`w-4 h-4 ${terminalsLoading ? 'animate-spin' : ''}`}
                />
                {terminalsLoading ? 'Atualizando...' : 'Atualizar lista'}
              </button>
              <button
                type="button"
                onClick={openCreateTerminalModal}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Criar catraca
              </button>
            </div>
          </div>

          {terminalsError && (
            <p className="text-sm text-red-400">{terminalsError}</p>
          )}

          {terminalsFallbackNotice && terminals.length > 0 && (
            <p className="text-xs text-slate-400 bg-slate-950/70 border border-slate-800 rounded-lg px-3.5 py-2.5">
              Mostrando catracas detectadas pelos acessos recentes. Clique em
              Editar ou Criar catraca para definir numero, local e lista.
            </p>
          )}

          {terminals.length === 0 ? (
            <div className="py-8 text-center border-t border-slate-800 text-sm text-slate-400">
              Nenhuma catraca criada ainda. Clique em Criar catraca para definir
              o numero, local e lista de cadastro.
            </div>
          ) : (
            <div className="divide-y divide-slate-800 border-t border-slate-800">
              {terminals.map((term) => (
                <div
                  key={term.id}
                  className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-lg bg-slate-800 border border-slate-700 flex flex-col items-center justify-center text-slate-200 shrink-0">
                      <MonitorSmartphone className="w-4 h-4 text-blue-400" />
                      <span className="text-[10px] font-mono-tabular font-semibold leading-tight mt-0.5">
                        #{term.number}
                      </span>
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-semibold text-slate-100 truncate">
                          {term.name}
                        </span>
                        <span className="text-xs font-mono-tabular text-blue-300 bg-blue-950/70 border border-blue-800/60 px-1.5 py-0.5 rounded shrink-0">
                          Nº {term.number}
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="w-3 h-3 text-slate-500" />
                          {term.location || 'Local nao informado'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Lista:{' '}
                          <strong className="text-slate-200 font-medium">
                            {term.listName === 'Todas'
                              ? 'Todas as pessoas'
                              : term.listName}
                          </strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">
                          {term.source === 'logs'
                            ? `${term.peopleCount} acesso(s)`
                            : `${term.peopleCount} pessoa(s) em cache`}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">
                          {term.lastSyncAt > 0
                            ? `Atualizado ${fmtDate(term.lastSyncAt)}`
                            : 'Aguardando sincronizacao'}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEditTerminalModal(term)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 text-slate-200 hover:border-blue-500 hover:bg-slate-800 transition-colors"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Editar
                    </button>
                    {term.source !== 'logs' && (
                      <button
                        type="button"
                        onClick={() => setDeleteTerminalTarget(term)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-700 text-red-400 hover:border-red-500 hover:bg-red-950/30 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Excluir
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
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

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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

            <div className="space-y-1.5">
              <label
                htmlFor="new-person-list"
                className="block text-xs text-slate-400"
              >
                Lista de cadastro
              </label>
              <input
                id="new-person-list"
                type="text"
                list="person-lists-datalist"
                maxLength={60}
                value={newListName}
                onChange={(e) => setNewListName(e.target.value)}
                placeholder="Ex: Geral"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <datalist id="person-lists-datalist">
            {availableLists.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>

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
          <div className="space-y-1.5">
            <label className="block text-xs text-slate-400">
              Lista de cadastro
            </label>
            <input
              type="text"
              list="person-lists-datalist"
              maxLength={60}
              value={editListName}
              onChange={(e) => setEditListName(e.target.value)}
              placeholder="Geral"
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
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

      {/* CSV Batch Import Modal */}
      <Modal
        open={importOpen}
        title="Importar planilha (CSV)"
        onClose={() => setImportOpen(false)}
      >
        <div className="space-y-4">
          <div className="p-3.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 space-y-2">
            <p className="font-semibold text-slate-100">
              Campos necessarios na planilha:
            </p>
            <ul className="list-disc pl-4 space-y-1 text-slate-400">
              <li>
                <strong className="text-slate-200">nome</strong> (obrigatorio):
                nome completo da pessoa
              </li>
              <li>
                <strong className="text-slate-200">carteirinha</strong>{' '}
                (obrigatorio): numero unico usado no Primeiro Acesso
              </li>
              <li>
                <strong className="text-slate-200">lista</strong> (opcional):
                nome da lista de cadastro (padrao: Geral)
              </li>
              <li>
                <strong className="text-slate-200">bloqueado</strong>{' '}
                (opcional): <span className="font-mono-tabular">sim</span> ou{' '}
                <span className="font-mono-tabular">nao</span>
              </li>
            </ul>
            <button
              type="button"
              onClick={handleDownloadCsvTemplate}
              className="inline-flex items-center gap-1.5 mt-1 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-blue-300 hover:bg-slate-800 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              Baixar modelo CSV pronto
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 cursor-pointer transition-colors">
              <Upload className="w-4 h-4" />
              {importFileName ? 'Trocar arquivo CSV' : 'Selecionar arquivo CSV'}
              <input
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={handleImportCsvFile}
              />
            </label>
            {importFileName && (
              <span className="text-xs text-slate-400 truncate max-w-xs">
                {importFileName}
              </span>
            )}
          </div>

          {importRows.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-mono-tabular text-emerald-400">
                {importRows.length} pessoa(s) pronta(s) para importar
                {importSkipped > 0
                  ? ` · ${importSkipped} linha(s) ignorada(s)`
                  : ''}
              </p>
              <div className="max-h-44 overflow-y-auto divide-y divide-slate-800 border border-slate-800 rounded-lg text-xs">
                {importRows.slice(0, 8).map((r) => (
                  <div
                    key={r.cardNumber}
                    className="px-3 py-2 flex items-center justify-between gap-3"
                  >
                    <span className="text-slate-100 font-medium truncate">
                      {r.name}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono-tabular text-slate-300">
                        {r.cardNumber}
                      </span>
                      {r.blocked && (
                        <span className="text-red-400">Bloqueado</span>
                      )}
                    </div>
                  </div>
                ))}
                {importRows.length > 8 && (
                  <div className="px-3 py-2 text-slate-400 text-center">
                    + {importRows.length - 8} pessoa(s)...
                  </div>
                )}
              </div>
            </div>
          )}

          {importError && (
            <p className="text-sm text-red-400">{importError}</p>
          )}
          {importResult && (
            <p className="text-sm text-emerald-400">{importResult}</p>
          )}

          <div className="flex justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setImportOpen(false)}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Fechar
            </button>
            <button
              type="button"
              disabled={importing || importRows.length === 0}
              onClick={() => void handleConfirmImport()}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors disabled:opacity-50"
            >
              {importing
                ? 'Importando...'
                : `Importar ${importRows.length > 0 ? `(${importRows.length})` : ''}`}
            </button>
          </div>
        </div>
      </Modal>

      {/* Create / Edit Terminal Modal */}
      <Modal
        open={terminalModalOpen}
        title={editingTerminalId ? 'Editar catraca' : 'Criar nova catraca'}
        onClose={() => setTerminalModalOpen(false)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleSaveTerminal} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor="term-number"
                className="block text-xs text-slate-400"
              >
                Numero
              </label>
              <input
                id="term-number"
                type="text"
                required
                maxLength={20}
                value={termNumber}
                onChange={(e) => setTermNumber(e.target.value)}
                placeholder="01"
                className="w-full px-3.5 py-2.5 text-sm font-mono-tabular rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
              />
            </div>

            <div className="sm:col-span-2 space-y-1.5">
              <label
                htmlFor="term-name"
                className="block text-xs text-slate-400"
              >
                Nome da catraca
              </label>
              <input
                id="term-name"
                type="text"
                required
                maxLength={80}
                value={termName}
                onChange={(e) => setTermName(e.target.value)}
                placeholder="Ex: Catraca 01"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="term-location"
              className="block text-xs text-slate-400"
            >
              Local
            </label>
            <input
              id="term-location"
              type="text"
              required
              maxLength={80}
              value={termLocation}
              onChange={(e) => setTermLocation(e.target.value)}
              placeholder="Ex: Recepcao Principal"
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="term-list"
              className="block text-xs text-slate-400"
            >
              Lista de cadastro que vai usar
            </label>
            <select
              id="term-list"
              value={termListName}
              onChange={(e) => setTermListName(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
            >
              <option value="Todas">Todas as pessoas cadastradas</option>
              {availableLists.map((listOpt) => (
                <option key={listOpt} value={listOpt}>
                  Lista: {listOpt}
                </option>
              ))}
              <option value="__custom__">Outra lista (digitar nome)...</option>
            </select>
          </div>

          {termListName === '__custom__' && (
            <div className="space-y-1.5">
              <label
                htmlFor="term-custom-list"
                className="block text-xs text-slate-400"
              >
                Nome da nova lista
              </label>
              <input
                id="term-custom-list"
                type="text"
                required
                maxLength={60}
                value={termCustomList}
                onChange={(e) => setTermCustomList(e.target.value)}
                placeholder="Ex: Turma Manha"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
              />
            </div>
          )}

          <div className="p-3 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 space-y-1">
            <div>
              Numero de identificacao da catraca:{' '}
              <strong className="font-mono-tabular text-blue-300">
                {termNumber.trim() || '01'}
              </strong>
            </div>
            <div>
              E-mail de confirmacao na catraca:{' '}
              <strong className="font-mono-tabular text-slate-100">
                {KIOSK_CONFIRM_EMAIL}
              </strong>
            </div>
          </div>

          {termFormError && (
            <p className="text-sm text-red-400">{termFormError}</p>
          )}

          <div className="flex justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setTerminalModalOpen(false)}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={savingTerminal}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors disabled:opacity-60"
            >
              {savingTerminal
                ? 'Salvando...'
                : editingTerminalId
                  ? 'Salvar alteracoes'
                  : 'Criar catraca'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Terminal Confirmation Popup */}
      <Modal
        open={deleteTerminalTarget !== null}
        title={`Excluir ${deleteTerminalTarget?.name || 'catraca'}?`}
        onClose={() => setDeleteTerminalTarget(null)}
        maxWidth="max-w-sm"
      >
        <p className="text-sm text-slate-300 mb-4">
          Tem certeza que deseja excluir a catraca{' '}
          <strong className="text-slate-100">
            Nº {deleteTerminalTarget?.number} — {deleteTerminalTarget?.name}
          </strong>
          {deleteTerminalTarget?.location
            ? ` (${deleteTerminalTarget.location})`
            : ''}
          ?
        </p>
        <div className="flex justify-end gap-2.5">
          <button
            type="button"
            disabled={deletingTerminal}
            onClick={() => setDeleteTerminalTarget(null)}
            className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={deletingTerminal}
            onClick={() => void handleConfirmDeleteTerminal()}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-red-600 hover:bg-red-500 text-white transition-colors disabled:opacity-60"
          >
            {deletingTerminal ? 'Excluindo...' : 'Excluir'}
          </button>
        </div>
      </Modal>
    </div>
  );
}
