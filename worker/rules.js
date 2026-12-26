// What counts as a valid score. Kept apart from the storage so it can be tested alone.
const MAX_BODY = 300
const NAME = /^[A-ZÑ]{4}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// Generous on purpose: these stop invented scores, not good players.
const TOP_SPEED = 36 // m/s
const POINTS_PER_METRE = 30
const HEAD_START = 60
const BONUS = 600

const BLOCKED = new Set(
  'PUTO PUTA PUTI CULO COÑO JOTO PENE VERG VRGA PITO TETA MRDA NAZI KKKK FUCK SHIT CUNT DICK COCK TITS RAPE SLUT FAGS NIGG COON KIKE'.split(' '),
)

const isCount = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max

export const isUuid = (value) => typeof value === 'string' && UUID.test(value)

export const isName = (value) => typeof value === 'string' && NAME.test(value) && !BLOCKED.has(value)

/** Reads a small JSON object, or null for anything else. */
export const readJson = async (request) => {
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) return null
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BODY) return null
  const text = await request.text()
  if (text.length > MAX_BODY) return null
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

export const checkEntry = ({ name, score, distance }) => {
  if (!isName(name)) return { error: 'invalid_name' }
  if (!isCount(score, 10_000_000) || score === 0) return { error: 'invalid_score' }
  if (!isCount(distance, 1_000_000)) return { error: 'invalid_distance' }
  return { entry: { name, score, distance } }
}

export const isPlausible = ({ score, distance, seconds }) =>
  distance <= seconds * TOP_SPEED + HEAD_START && score <= distance * POINTS_PER_METRE + BONUS
