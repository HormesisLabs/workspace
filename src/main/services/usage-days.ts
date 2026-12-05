import { app } from 'electron'
import { join } from 'path'
import { ActiveDays } from './transcript-archive/active-days'

/**
 * The founder's days of use (466 s3): the local dates on which he touched a Workspace window, recorded by the
 * transcript archive host on input, mouse and focus whether or not archiving is on. One instance per process, so a
 * reader never holds a stale copy of what the recorder wrote. 489 s2: learned "Not a question" rules expire on it.
 */
let usage: ActiveDays | undefined
export const founderActiveDays = (): ActiveDays => usage ??= new ActiveDays(join(app.getPath('userData'), 'transcript-active-days.json'))
