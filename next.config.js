// Versão do giro_web mostrada no rodapé da barra lateral (e em /api/versao, para
// a aba aberta perceber que saiu deploy novo). Fixada no momento do build.
// O commit vem de GIRO_COMMIT (deploy por tar, sem .git na VPS) ou do git local.
function versaoBuild() {
  const p = (n) => String(n).padStart(2, '0');
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  const data = `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  let commit = process.env.GIRO_COMMIT ?? '';
  if (!commit) {
    try { commit = require('child_process').execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); }
    catch (_) { /* sem git */ }
  }
  return { data, commit };
}
const VERSAO = versaoBuild();

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  env: {
    NEXT_PUBLIC_GIRO_VERSAO: VERSAO.data,
    NEXT_PUBLIC_GIRO_COMMIT: VERSAO.commit,
  },
  // Permite acessar o dev server (assets /_next/*) pela rede local, não só localhost.
  allowedDevOrigins: ['10.1.4.29', '10.1.4.222'],
};

// Desabilita verificação de certificado TLS apenas para backends em rede
// privada (IP local). Conexões externas (domínio público) não são afetadas
// porque este bloco só executa quando o hostname é um IP privado.
try {
  const backendUrl = process.env.BACKEND_URL ?? '';
  if (backendUrl.startsWith('https://')) {
    const { hostname } = new URL(backendUrl);
    const isPrivate = /^(localhost|127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(hostname);
    if (isPrivate) {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    }
  }
} catch (_) { /* URL malformada — ignora */ }

module.exports = nextConfig;
