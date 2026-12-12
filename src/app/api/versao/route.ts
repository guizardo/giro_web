import { NextResponse } from 'next/server';

// Versão do build que está rodando no servidor. A aba aberta compara com a
// versão com que foi carregada para avisar que saiu atualização.
export const dynamic = 'force-dynamic';

export function GET() {
  return NextResponse.json(
    { versao: process.env.NEXT_PUBLIC_GIRO_VERSAO ?? '', commit: process.env.NEXT_PUBLIC_GIRO_COMMIT ?? '' },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
