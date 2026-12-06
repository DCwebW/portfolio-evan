import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'

// Cette route ne reçoit plus le fichier : elle renvoie une URL signée avec
// laquelle le navigateur envoie le fichier directement à R2. Les fonctions
// Vercel refusent tout corps de requête de plus de 4,5 Mo
// (FUNCTION_PAYLOAD_TOO_LARGE), ce qui bloquait l'envoi des vidéos.
// Nécessite une règle CORS autorisant PUT sur chaque bucket R2.

const r2 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
  // Sans cela, le SDK ajoute un checksum CRC32 à l'URL signée que R2 ne peut
  // pas vérifier lors d'un PUT envoyé par le navigateur.
  requestChecksumCalculation: 'WHEN_REQUIRED',
})

// Un bucket R2 dédié par catégorie de projet
const BUCKET_BY_CATEGORY: Record<string, string | undefined> = {
  graphisme: process.env.R2_BUCKET_IMAGES,
  video: process.env.R2_BUCKET_VIDEO,
  prise_de_vue: process.env.R2_BUCKET_PRISES_DE_VUE,
}

// URL publique r2.dev (ou domaine personnalisé) associée à chaque bucket,
// utilisée pour construire l'URL finale stockée en base
const PUBLIC_URL_BY_CATEGORY: Record<string, string | undefined> = {
  graphisme: process.env.R2_PUBLIC_URL_IMAGES,
  video: process.env.R2_PUBLIC_URL_VIDEO,
  prise_de_vue: process.env.R2_PUBLIC_URL_PRISES_DE_VUE,
}

const MAX_FILE_SIZE = 200 * 1024 * 1024 // 200 Mo
const URL_EXPIRES_IN_SECONDS = 10 * 60

// Certains navigateurs/OS ne renseignent pas file.type pour certains formats
// vidéo (.mov, .avi, .mkv...) : sans Content-Type correct, la balise <video>
// refuse silencieusement de lire le fichier même si l'URL fonctionne en accès direct.
const CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  m4v: 'video/x-m4v',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
}

function resolveContentType(fileName: string, declaredType: unknown): string {
  if (typeof declaredType === 'string' && declaredType) return declaredType
  const extension = fileName.split('.').pop()?.toLowerCase()
  return (extension && CONTENT_TYPE_BY_EXTENSION[extension]) || 'application/octet-stream'
}

function sanitizeFileName(name: string) {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_')
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Corps de requête invalide.' }, { status: 400 })
  }

  const { fileName, contentType, size, category } = body

  if (typeof fileName !== 'string' || !fileName.trim()) {
    return NextResponse.json({ error: 'Nom de fichier manquant.' }, { status: 400 })
  }
  if (typeof category !== 'string' || !(category in BUCKET_BY_CATEGORY)) {
    return NextResponse.json({ error: 'Catégorie invalide.' }, { status: 400 })
  }
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) {
    return NextResponse.json({ error: 'Taille de fichier invalide.' }, { status: 400 })
  }
  if (size > MAX_FILE_SIZE) {
    return NextResponse.json({ error: 'Fichier trop volumineux (200 Mo max).' }, { status: 400 })
  }

  const bucket = BUCKET_BY_CATEGORY[category]
  if (!bucket) {
    return NextResponse.json(
      { error: `Aucun bucket R2 configuré pour la catégorie "${category}" (variable d'environnement manquante).` },
      { status: 500 }
    )
  }
  const publicBaseUrl = PUBLIC_URL_BY_CATEGORY[category]
  if (!publicBaseUrl) {
    return NextResponse.json(
      { error: `Aucune URL publique R2 configurée pour la catégorie "${category}" (variable d'environnement manquante).` },
      { status: 500 }
    )
  }
  if (!process.env.R2_ACCOUNT_ID || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY) {
    return NextResponse.json(
      { error: 'Configuration R2 incomplète : R2_ACCOUNT_ID, R2_ACCESS_KEY_ID et R2_SECRET_ACCESS_KEY doivent être définies dans .env.' },
      { status: 500 }
    )
  }

  const key = `${randomUUID()}-${sanitizeFileName(fileName)}`
  const resolvedContentType = resolveContentType(fileName, contentType)

  try {
    // ContentType et ContentLength font partie de la signature : le navigateur
    // doit envoyer exactement ce type et cette taille, sinon R2 refuse le PUT.
    const uploadUrl = await getSignedUrl(
      r2,
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: resolvedContentType,
        ContentLength: size,
      }),
      { expiresIn: URL_EXPIRES_IN_SECONDS }
    )

    const url = `${publicBaseUrl.replace(/\/$/, '')}/${key}`

    return NextResponse.json({ key, url, uploadUrl, contentType: resolvedContentType }, { status: 201 })
  } catch (err) {
    console.error('POST /api/admin/upload-url', err)
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? `Impossible de préparer l'envoi vers R2 : ${err.message}`
            : "Impossible de préparer l'envoi vers R2.",
      },
      { status: 500 }
    )
  }
}
