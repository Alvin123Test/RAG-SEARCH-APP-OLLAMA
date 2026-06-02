import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { generateAnswer, generateEmbedding } from '@/src/lib/ollama';

interface SearchRequestBody {
  query?: unknown;
}

interface MatchedDocument {
  content: string;
  metadata?: unknown;
  similarity?: number;
}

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

  return {
    supabase: createClient(url, anonKey),
  };
}

export async function POST(req: Request) {
  try {
    const { supabase } = getServiceClients();
    const { query } = (await req.json()) as SearchRequestBody;

    if (typeof query !== 'string' || !query.trim()) {
      return NextResponse.json({ error: 'Query is required' }, { status: 400 });
    }

    // Generate an Ollama embedding for the user's query in the same vector
    // space as the uploaded document chunks.
    const queryEmbedding = await generateEmbedding(query);

    // Find similar documents using vector similarity search
    // The match_documents function finds the 5 most similar chunks
    const { data: results, error } = await supabase.rpc('match_documents', {
      query_embedding: JSON.stringify(queryEmbedding),
      match_threshold: 0.0,  // Accept any similarity (you can increase this for stricter matching)
      match_count: 5,        // Return top 5 most similar chunks
    });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    // Combine retrieved chunks into context
    // These chunks will be used as context for the AI to generate an answer
    const typedResults = (results || []) as MatchedDocument[];
    const context = typedResults.map((r) => r.content).join('\n---\n');

    const prompt = `You are a helpful assistant. Use only the provided context to answer the question. If the answer is not in the context, say you do not know.\n\nContext:\n${context || 'No matching document context was found.'}\n\nQuestion:\n${query}`;
    const answer = await generateAnswer(prompt);

    return NextResponse.json({
      answer,
      sources: typedResults,
    });
  } catch (error) {
    return NextResponse.json({ error: getErrorMessage(error, 'Search failed') }, { status: 500 });
  }
}
