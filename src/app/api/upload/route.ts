import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import mammoth from 'mammoth';
import { generateEmbedding } from '@/src/lib/ollama';

interface PdfTextRun {
  T?: string;
}

interface PdfTextItem {
  R?: PdfTextRun[];
}

interface PdfPage {
  Texts?: PdfTextItem[];
}

interface PdfData {
  Pages?: PdfPage[];
}

interface PdfParserError {
  parserError?: string;
}

interface PdfParserInstance {
  on(event: 'pdfParser_dataError', callback: (error: PdfParserError) => void): void;
  on(event: 'pdfParser_dataReady', callback: (data: PdfData) => void): void;
  parseBuffer(buffer: Buffer): void;
}

type PdfParserConstructor = new (context?: unknown, needRawText?: boolean) => PdfParserInstance;

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function getServiceClients() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY;

  if (!url || !anonKey) {
    throw new Error(
      'Missing Supabase environment variables. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY.'
    );
  }

  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  return {
    supabaseStorage: createClient(url, serviceKey || anonKey),
    supabase: createClient(url, anonKey),
  };
}

function safeDecodeURIComponent(str: string): string {
  try { 
    return decodeURIComponent(str); 
  } catch { 
    try { 
      return decodeURIComponent(str.replace(/%/g, '%25')); 
    } catch { 
      return str; 
    } 
  }
}

async function extractTextFromFile(file: File): Promise<string> {
  const buffer = Buffer.from(await file.arrayBuffer());
  const fileName = file.name.toLowerCase();

  if (fileName.endsWith('.pdf')) {
    const PDFParser = (await import('pdf2json')).default as unknown as PdfParserConstructor;
    return new Promise((resolve, reject) => {
      const pdfParser = new PDFParser(null, true);
      pdfParser.on('pdfParser_dataError', (err) => 
        reject(new Error(`PDF parsing error: ${err.parserError || 'Unknown parser error'}`))
      );
      pdfParser.on('pdfParser_dataReady', (pdfData) => {
        try {
          let fullText = '';
          pdfData.Pages?.forEach((page) => 
            page.Texts?.forEach((text) => 
              text.R?.forEach((r) => 
                r.T && (fullText += safeDecodeURIComponent(r.T) + ' ')
              )
            )
          );
          resolve(fullText.trim());
        } catch (error) {
          reject(new Error(`Error extracting text: ${getErrorMessage(error, 'Unknown extraction error')}`));
        }
      });
      pdfParser.parseBuffer(buffer);
    });
  } else if (fileName.endsWith('.docx')) {
    const result = await mammoth.extractRawText({ buffer });
    return result.value;
  } else if (fileName.endsWith('.txt')) {
    return buffer.toString('utf-8');
  } else {
    throw new Error('Unsupported file type. Please upload PDF, DOCX, or TXT files.');
  }
}

export async function POST(req: Request) {
  try {
    const { supabaseStorage, supabase } = getServiceClients();
    const file = (await req.formData()).get('file') as File;
    if (!file) {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 });
    }

    const documentId = crypto.randomUUID();
    const uploadDate = new Date().toISOString();
    const filePath = `${documentId}.${file.name.split('.').pop() || 'bin'}`;

    // Extract and embed before storing the file so Ollama failures do not leave
    // orphaned files in Supabase Storage.
    const text = await extractTextFromFile(file);
    if (!text || text.trim().length === 0) {
      return NextResponse.json({ 
        error: 'Could not extract text from file' 
      }, { status: 400 });
    }

    const textSplitter = new RecursiveCharacterTextSplitter({
      chunkSize: 800,
      chunkOverlap: 100,
    });
    const chunks = await textSplitter.splitText(text);

    const embeddings: number[][] = [];
    for (const chunk of chunks) {
      embeddings.push(await generateEmbedding(chunk));
    }

    const fileBuffer = Buffer.from(await file.arrayBuffer());
    const { error: storageError } = await supabaseStorage.storage
      .from('documents')
      .upload(filePath, fileBuffer, {
        contentType: file.type || 'application/octet-stream',
        upsert: false,
      });

    if (storageError) {
      const msg = storageError.message || 'Unknown storage error';
      if (msg.includes('row-level security') || msg.includes('RLS')) {
        return NextResponse.json({ 
          success: false, 
          error: `Storage RLS error: ${msg}. Ensure SUPABASE_SERVICE_ROLE_KEY is set.` 
        }, { status: 500 });
      }
      return NextResponse.json({ 
        success: false, 
        error: `Failed to store file: ${msg}` 
      }, { status: 500 });
    }

    const { data: urlData } = supabaseStorage.storage
      .from('documents')
      .getPublicUrl(filePath);

    const rows = chunks.map((chunk, i) => ({
      content: chunk,
      metadata: { 
        source: file.name,
        document_id: documentId,
        file_name: file.name,
        file_type: file.type || file.name.split('.').pop(),
        file_size: file.size,
        upload_date: uploadDate,
        chunk_index: i,
        total_chunks: chunks.length,
        file_path: filePath,
        file_url: urlData.publicUrl,
      },
      embedding: JSON.stringify(embeddings[i]),
      file_path: filePath,
      file_url: urlData.publicUrl,
    }));

    const { error: insertError } = await supabase.from('documents').insert(rows);

    if (insertError) {
      await supabaseStorage.storage.from('documents').remove([filePath]);
      return NextResponse.json({ 
        success: false, 
        error: insertError.message 
      }, { status: 500 });
    }

    return NextResponse.json({ 
      success: true, 
      documentId, 
      fileName: file.name, 
      chunks: chunks.length, 
      textLength: text.length, 
      fileUrl: urlData.publicUrl 
    });
  } catch (error) {
    return NextResponse.json({ 
      success: false, 
      error: getErrorMessage(error, 'Failed to process file') 
    }, { status: 500 });
  }
}
