import { createClient } from '@supabase/supabase-js'
import { PHASE_PRODUCTION_BUILD } from 'next/constants'
import type { Project, ProjectCategory } from './projects'
import { getProjectsSnapshot } from './projectsSnapshot'

export type ProjectsByCategory = Record<ProjectCategory, Project[]>

function groupByCategory(projects: Project[]): ProjectsByCategory {
  const grouped: ProjectsByCategory = { graphisme: [], video: [], prise_de_vue: [] }
  for (const project of projects) grouped[project.category]?.push(project)
  return grouped
}

// Projets affichés sur la page d'accueil. La page est statique : cette
// fonction ne tourne qu'au build et lorsque l'admin appelle revalidatePath('/')
// après un ajout, une modification ou une suppression. Les visiteurs ne
// déclenchent donc jamais d'appel à Supabase.
export async function getPublicProjects(): Promise<ProjectsByCategory> {
  try {
    // Client sans cookies : utiliser cookies() rendrait la page dynamique.
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } }
    )
    const { data, error } = await supabase
      .from('projects')
      .select('*')
      .order('display_order', { ascending: true })

    if (error) throw error
    return groupByCategory((data as Project[]) ?? [])
  } catch (err) {
    // Au build (Supabase en pause par exemple), on se rabat sur le snapshot
    // pour ne pas bloquer le déploiement.
    if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) {
      console.warn('[publicProjects] Supabase indisponible au build, snapshot utilisé :', err)
      return groupByCategory(getProjectsSnapshot())
    }
    // Après le build, on relance l'erreur : Next.js garde alors la dernière
    // version générée de la page plutôt que d'afficher un snapshot périmé.
    throw err
  }
}
