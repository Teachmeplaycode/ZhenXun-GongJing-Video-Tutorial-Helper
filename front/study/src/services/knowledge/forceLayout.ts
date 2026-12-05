/** Small dependency-free force simulation for the knowledge graph (≤ a few hundred nodes). */

export type SimNode = {
  id: string
  x: number
  y: number
  vx: number
  vy: number
  radius: number
  group: string
  pinned?: boolean
}

export type SimLink = { source: string; target: string; strength: number }

export function hashUnit(text: string, salt = 0): number {
  let hash = 2166136261 ^ salt
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return ((hash >>> 0) % 10_000) / 10_000
}

export class ForceSimulation {
  nodes: SimNode[]
  links: SimLink[]
  alpha = 1
  private index: Map<string, SimNode>

  constructor(nodes: Omit<SimNode, 'x' | 'y' | 'vx' | 'vy'>[], links: SimLink[], previous?: Map<string, { x: number; y: number }>) {
    const groups = [...new Set(nodes.map((node) => node.group))]
    this.nodes = nodes.map((node) => {
      const kept = previous?.get(node.id)
      // Deterministic seed: each chapter starts around its own angle so clusters separate early.
      const angle = (groups.indexOf(node.group) / Math.max(1, groups.length)) * Math.PI * 2 + hashUnit(node.id) * 1.2
      const distance = 120 + hashUnit(node.id, 7) * 160
      return { ...node, x: kept?.x ?? Math.cos(angle) * distance, y: kept?.y ?? Math.sin(angle) * distance, vx: 0, vy: 0 }
    })
    this.index = new Map(this.nodes.map((node) => [node.id, node]))
    this.links = links.filter((link) => this.index.has(link.source) && this.index.has(link.target))
    if (previous?.size) this.alpha = 0.3
  }

  node(id: string) {
    return this.index.get(id)
  }

  tick() {
    const { nodes, alpha } = this
    const repulsion = 7600 * alpha
    for (let i = 0; i < nodes.length; i += 1) {
      const a = nodes[i]
      for (let j = i + 1; j < nodes.length; j += 1) {
        const b = nodes[j]
        let dx = b.x - a.x
        let dy = b.y - a.y
        let distance2 = dx * dx + dy * dy
        if (distance2 < 1) {
          dx = hashUnit(a.id + b.id) - 0.5
          dy = hashUnit(b.id + a.id) - 0.5
          distance2 = 1
        }
        // Labels hang below nodes and Chinese titles are wide, so keep generous clearance.
        const minimum = a.radius + b.radius + 64
        const force = repulsion / distance2 + (distance2 < minimum * minimum ? (minimum - Math.sqrt(distance2)) * 0.6 * alpha : 0)
        const distance = Math.sqrt(distance2)
        const fx = (dx / distance) * force
        const fy = (dy / distance) * force
        a.vx -= fx
        a.vy -= fy
        b.vx += fx
        b.vy += fy
      }
    }
    for (const link of this.links) {
      const source = this.index.get(link.source)!
      const target = this.index.get(link.target)!
      const dx = target.x - source.x
      const dy = target.y - source.y
      const distance = Math.max(1, Math.hypot(dx, dy))
      const rest = 90 + source.radius + target.radius
      const force = (distance - rest) * 0.04 * link.strength * alpha
      source.vx += (dx / distance) * force
      source.vy += (dy / distance) * force
      target.vx -= (dx / distance) * force
      target.vy -= (dy / distance) * force
    }
    const centroids = new Map<string, { x: number; y: number; count: number }>()
    for (const node of nodes) {
      const centroid = centroids.get(node.group) ?? { x: 0, y: 0, count: 0 }
      centroid.x += node.x
      centroid.y += node.y
      centroid.count += 1
      centroids.set(node.group, centroid)
    }
    for (const node of nodes) {
      const centroid = centroids.get(node.group)!
      // Pull toward the chapter cluster and gently toward the origin.
      node.vx += ((centroid.x / centroid.count - node.x) * 0.012 - node.x * 0.004) * alpha
      node.vy += ((centroid.y / centroid.count - node.y) * 0.012 - node.y * 0.004) * alpha
      if (node.pinned) {
        node.vx = 0
        node.vy = 0
        continue
      }
      node.vx *= 0.82
      node.vy *= 0.82
      node.x += node.vx
      node.y += node.vy
    }
    this.alpha = Math.max(0, this.alpha * 0.985 - 0.0005)
  }

  run(iterations: number) {
    for (let index = 0; index < iterations && this.alpha > 0.02; index += 1) this.tick()
  }

  reheat(alpha = 0.35) {
    this.alpha = Math.max(this.alpha, alpha)
  }

  bounds() {
    if (!this.nodes.length) return { minX: -100, minY: -100, maxX: 100, maxY: 100 }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const node of this.nodes) {
      minX = Math.min(minX, node.x - node.radius - 60)
      maxX = Math.max(maxX, node.x + node.radius + 60)
      minY = Math.min(minY, node.y - node.radius - 30)
      maxY = Math.max(maxY, node.y + node.radius + 40)
    }
    return { minX, minY, maxX, maxY }
  }
}
