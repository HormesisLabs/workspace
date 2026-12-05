export interface ObligationRow {
  assignmentId:string;obligationId:string;state:'active'|'paused'|'completed'|'cancelled'
  owner:{paneId:string;ptyId:string;provider:'claude'|'codex';providerSessionId:string}
  nextActor:ObligationRow['owner'];kind:string;candidate:string;attempt:string
  deliveryState:string;awaited:string;ackBy:number;checkpointBy:number;label:string
  capability:{state:string;wakeAckProven:boolean;reason:string};automaticallySupervised:boolean
  blocker?:{reason:string;resolver:ObligationRow['owner']|'human';recovery:string}
  /** founder.137 §2.1, all read-only projections of fields the records already store. */
  lead?:ObligationRow['owner'];parentRunId?:string;parentNodeId?:string;at?:number;receipt?:string
}
export interface ObligationStatus {assignments:ObligationRow[];escalations:unknown[];nextCheckAt?:number;monitorError:string|null;nativeWakeEnabled:false}
