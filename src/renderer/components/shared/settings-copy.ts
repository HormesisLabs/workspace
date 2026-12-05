/** 410 (alpha audit S2): Settings words a public user reads. Founder mode keeps its developer wording where it needs it
 *  (SettingsOverlay.tsx branches on `FEATURES.founderTools`). */
export const SETTINGS_COPY = {
  /** The approval policy's scope. Graphs are named only in a build that has them ("including graphs" showed with graphs off). */
  approvalAppliesTo: (graphs: boolean) => `Applies to new and resumed agents${graphs ? ', including graphs' : ''}.`,
  /** One operating system's words, whichever it is (it named Notification Center, Action Center and libnotify on a Mac). */
  nativeLabel: 'System notifications',
  nativeHint: "When Workspace isn't in front, show a notification from your system. Clicking it brings Workspace forward.",
  /** Setting Claude up by hand, in plain words; the two file names are set in code type between the parts. */
  manualIntro: ['Set up by hand: if you would rather edit ', ' yourself, paste this into its ', ' section.'] as const,
  manualNote: 'It points at the copy of Workspace you are running. If you move or replace the app, copy it again.',
} as const
