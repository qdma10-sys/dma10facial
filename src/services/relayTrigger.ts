const STORAGE_ESP32_KEY = 'catraca_esp32_config';

export interface Esp32Config {
  enabled: boolean;
  url: string;
  method: 'GET' | 'POST';
}

const DEFAULT_CONFIG: Esp32Config = {
  enabled: false,
  url: 'http://192.168.1.50/liberar',
  method: 'GET',
};

export const esp32Service = {
  getConfig(): Esp32Config {
    try {
      const raw = localStorage.getItem(STORAGE_ESP32_KEY);
      if (!raw) return { ...DEFAULT_CONFIG };
      const parsed = JSON.parse(raw) as Partial<Esp32Config>;
      return {
        enabled: parsed.enabled === true,
        url:
          typeof parsed.url === 'string' && parsed.url.trim()
            ? parsed.url.trim()
            : DEFAULT_CONFIG.url,
        method: parsed.method === 'POST' ? 'POST' : 'GET',
      };
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  },

  saveConfig(cfg: Esp32Config): void {
    try {
      localStorage.setItem(
        STORAGE_ESP32_KEY,
        JSON.stringify({
          enabled: cfg.enabled,
          url: cfg.url.trim(),
          method: cfg.method === 'POST' ? 'POST' : 'GET',
        })
      );
    } catch {
      // ignore
    }
  },

  async trigger(
    personName: string,
    tabletName: string,
    overrideConfig?: Esp32Config
  ): Promise<{ ok: boolean; message: string }> {
    const cfg = overrideConfig ?? this.getConfig();
    const rawUrl = cfg.url.trim();
    if (!rawUrl) {
      return { ok: false, message: 'URL do ESP32 nao configurada.' };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      return { ok: false, message: 'URL do ESP32 invalida.' };
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return { ok: false, message: 'Use http:// ou https:// na URL do ESP32.' };
    }

    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 3000);

      try {
        if (cfg.method === 'POST') {
          await fetch(parsedUrl.toString(), {
            method: 'POST',
            mode: 'no-cors',
            headers: { 'Content-Type': 'text/plain' },
            body: JSON.stringify({
              event: 'LIBERADO',
              name: personName,
              tablet: tabletName,
            }),
            signal: controller.signal,
          });
        } else {
          const target = new URL(parsedUrl.toString());
          target.searchParams.set('catraca', tabletName);
          await fetch(target.toString(), {
            method: 'GET',
            mode: 'no-cors',
            signal: controller.signal,
          });
        }
      } finally {
        window.clearTimeout(timer);
      }

      return { ok: true, message: 'Comando enviado ao ESP32.' };
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'Tempo esgotado ao conectar no ESP32.'
          : 'Nao foi possivel alcancar o ESP32 na rede local.';
      return { ok: false, message: msg };
    }
  },
};
