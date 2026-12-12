# Catraca Facial (React + Firebase)

Aplicacao web de controle de acesso por reconhecimento facial com prova de vida por piscada e painel administrativo sincronizado com Firebase Firestore e Firebase Authentication.

## Recursos

- **Catraca (Modo Quiosque)**:
  - Captura de video via webcam (`getUserMedia`) com alternancia de camera e fallback para teste por foto.
  - Deteccao facial em tempo real, marcacao de caixas delimitadoras e calculo de abertura ocular (Eye Aspect Ratio) para exigir piscada antes da liberacao.
  - Cadastro guiado em 5 amostras faciais com vetor normalizado de 128 dimensoes (`@vladmandic/face-api` com modelos locais em `/models`).
  - Persistencia local imediata (`localStorage`) e menu administrativo protegido por senha (padrao inicial `1234`): cadastrar pessoa, listar/bloquear/renomear/recadastrar/apagar pessoas, visualizar ultimos acessos, alterar senha e conectar ao painel na nuvem.
- **Painel (Administracao na Nuvem)**:
  - Autenticacao via Google (`Firebase Authentication`) e sincronizacao em tempo real com `Cloud Firestore` (`people` e `logs`).
  - Gerenciamento completo de pessoas (busca, bloqueio/desbloqueio, renomeacao e remocao).
  - Consulta de historico por periodo, pessoa e evento (`LIBERADO` / `BLOQUEADO`), exportacao CSV (`;`, UTF-8 BOM) e limpeza de acessos antigos.

## Scripts

- `npm run dev` — inicia o servidor de desenvolvimento na porta `3000`
- `npm run build` — valida TypeScript e gera o build de producao em `dist/`
- `npm run lint` — executa o ESLint no codigo TypeScript e nas regras `firestore.rules`
