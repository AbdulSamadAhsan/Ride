import { isPakistanResult, photonParams } from '../shared/region.mjs'

// Keep this endpoint specific to address lookup. No arbitrary outbound URLs.
export async function GET(request) {
  const url = new URL(request.url)
  const query = url.searchParams.get('q')?.trim() || ''
  if (query.length < 3 || query.length > 180) {
    return Response.json({ features: [] }, { status: 400 })
  }

  const args = photonParams(query)
  try {
    const result = await fetch('https://photon.komoot.io/api/?' + args, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'RoamCityRides/1.0 (+https://roam-city-rides.vercel.app/)',
      },
      signal: AbortSignal.timeout(5000),
    })
    if (!result.ok) {
      console.warn('Location search returned status', result.status)
      return Response.json({ features: [] }, { status: result.status === 429 ? 429 : 503 })
    }
    const body = await result.json()
    if (!Array.isArray(body?.features)) throw new Error('Invalid search response')
    return Response.json({ features: body.features.filter(isPakistanResult) }, {
      headers: {
        'Cache-Control': 'private, max-age=300',
        'Vercel-CDN-Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=7200',
      },
    })
  } catch {
    console.warn('Location service is unavailable')
    return Response.json({ features: [] }, { status: 503 })
  }
}
