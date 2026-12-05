# Pane tokens

## Threat model

The secrets API uses a pane token to identify the calling pane and its project.
An absent or unrecognized token is refused. A caller-supplied pane name or
process ID does not establish identity.

**THREAT MODEL**: this check is not a sandbox between same-user processes.
The token file has mode 0600. A process running as the same operating-system
user can read files accessible to that user. A local socket using kernel peer
credentials such as `LOCAL_PEERPID` would provide a separate caller check.
