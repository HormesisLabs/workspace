import { it, expect } from 'vitest'
import { queueInputOutcome } from './queue-input-confirm'
it('r3b ambiguous acceptance is unverifiable, without asserting the brief stayed in the composer', () => {
 const got=queueInputOutcome('i',{typed:true,submitted:false,method:'bracketed-paste',reason:'unverifiable'},null)
 expect(got).toMatchObject({httpStatus:202,interaction:'delivered',body:{ok:false,typed:true,submitted:false,reason:'unverifiable',confirmed:false,confirmation:'unconfirmed'}})
 expect(got.body.warning).toContain('may have been accepted')
 expect(got.body.warning).toContain('do not retype')
 expect(got.body.warning).not.toContain('remains in the composer')
})
it('r3b absent acceptance evidence does not claim knowledge of composer contents', () => {
 const got=queueInputOutcome('i',{typed:true,submitted:false,method:'bracketed-paste',reason:'brief not taken'},null)
 expect(got.body.warning).toContain('no evidence')
 expect(got.body.warning).toContain('do not retype')
 expect(got.body.warning).not.toContain('remains in the composer')
})
