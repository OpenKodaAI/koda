# Native account selection through the Core

The suite uses `desktopFixture` from `src/core/api/compose/m4-fixture`.
It supplies only the GitHub HTTP fixture through the connection override of
`openTestCore` from `src/core/api/testing`. Account creation, secure forms,
membership, tool exposure and run dispatch all use the composed client.

On 311a657e, `m5-native-client-red1` passed the form and model control.
The other five cases stopped at `integrations.startConnect` with
`rpc.not_found`. The connections router still needed its service. ESLint
and the Core type check passed. Vitest reported a limit of eight workers.

Re-run the whole file after binding the service. The pending cases cover
explicit and default identity selection, write classification and a stale
selector after unlinking or replacing a grant during a delayed model response.
The checks use synthetic credentials and no live GitHub service.

## Integrated Core

All 6 client cases ran in the integrated router suite on macOS. The production router enforced account selection and rejected a withdrawn identity during the model turn. The peers were local fixtures. This does not establish live vendor behavior.
