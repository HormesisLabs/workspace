export interface DiskDay { day: string; classes: Record<string, number | null> }
export interface ProjectDiskUsage {
  id: string; name: string; budgetBytes: number
  workerTrees: number | null; scratch: number | null; sessionTemp: number | null
  bytes: number | null; exceeded: boolean
}
export interface DiskUsageReport extends DiskDay {
  at: number; freeBytes: number | null; swapBytes: number | null; snapshotBytes: number | null
  snapshotNote: string; growers: { name: string; bytes: number }[]; baselineDay: string | null
  projects: ProjectDiskUsage[]; errors: string[]
}
