import { handleVercelDocumentExtraction } from '../../src/lib/vercelExtract';

export async function POST(request: Request): Promise<Response> {
  return handleVercelDocumentExtraction(request, 'health-card');
}
