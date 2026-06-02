const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434';
const DEFAULT_EMBED_MODEL = 'mxbai-embed-large';
const DEFAULT_GENERATE_MODEL = 'qwen3:8b';

interface OllamaEmbedResponse {
  embedding?: number[];
  embeddings?: number[][];
}

interface OllamaGenerateResponse {
  response?: string;
  error?: string;
}

function getOllamaBaseUrl() {
  return (process.env.OLLAMA_BASE_URL || DEFAULT_OLLAMA_BASE_URL).replace(/\/$/, '');
}

function getOllamaErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

async function postOllama<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${getOllamaBaseUrl()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const data = await response.json().catch(() => null) as (T & { error?: string }) | null;

  if (!response.ok) {
    throw new Error(data?.error || `Ollama request failed: ${response.status} ${response.statusText}`);
  }

  if (data?.error) {
    throw new Error(data.error);
  }

  if (!data) {
    throw new Error('Ollama returned an empty response.');
  }

  return data;
}

export function getOllamaModelNames() {
  return {
    embedModel: process.env.OLLAMA_EMBED_MODEL || DEFAULT_EMBED_MODEL,
    generateModel: process.env.OLLAMA_GENERATE_MODEL || DEFAULT_GENERATE_MODEL,
  };
}

export async function generateEmbedding(text: string) {
  const { embedModel } = getOllamaModelNames();

  try {
    const data = await postOllama<OllamaEmbedResponse>('/api/embed', {
      model: embedModel,
      input: text,
    });

    const embedding = data.embeddings?.[0] || data.embedding;
    if (!embedding) {
      throw new Error('Ollama did not return an embedding.');
    }

    return embedding;
  } catch (error) {
    const fallbackMessage = getOllamaErrorMessage(error, 'Failed to generate embedding.');

    try {
      const data = await postOllama<OllamaEmbedResponse>('/api/embeddings', {
        model: embedModel,
        prompt: text,
      });

      if (!data.embedding) {
        throw new Error('Ollama did not return an embedding.');
      }

      return data.embedding;
    } catch (fallbackError) {
      throw new Error(getOllamaErrorMessage(fallbackError, fallbackMessage));
    }
  }
}

export async function generateAnswer(prompt: string) {
  const { generateModel } = getOllamaModelNames();
  const data = await postOllama<OllamaGenerateResponse>('/api/generate', {
    model: generateModel,
    prompt,
    stream: false,
  });

  if (!data.response) {
    throw new Error('Ollama did not return an answer.');
  }

  return data.response;
}
