export function importProgressPatch(source, event) {
  switch (event.type) {
    case 'slots':
      return { total: source.total + event.slots.length, framesDone: false }
    case 'frame':
      return { ok: source.ok + 1 }
    case 'missing':
      return { missing: source.missing + 1 }
    case 'status':
      return { detail: event.message }
    case 'transcript':
      return { transcript: event }
    case 'screentext':
      return { screentext: event }
    case 'done':
      return { ...event.coverage, detail: '', framesDone: true }
    default:
      return {}
  }
}
