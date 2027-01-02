/** Remote access: the encrypted way in for the devices of the user (L24). */
export type {
  CallApprovals,
  DeviceCalls,
  DeviceParticipant,
  DeviceRecord,
  DeviceRegistry,
  PushTransport,
  RoomBridge,
  RelayFront,
  RelayState,
  RelayWebhooks,
  RemoteChannel,
  RemoteDevices,
  RemoteLink,
  RemotePush,
  RemoteRpc,
  RemoteSecretName,
  RemoteSecrets,
  RemoteShell,
  RestoreSeal,
  TailnetFront,
} from './ports';
export { registrationChallenge } from './credentials';
export { restoreSeal } from './restore';
export { remoteApi } from './rpc';
export { createRemote, type Remote, type RemoteDeps } from './service';
export { createRelayClient } from './relay/client';
export type { ConnectTls } from './relay/dial';
export { roomOrigin, webhookBase } from './relay/room';
export { hashOf as tokenHashOf } from './pairing';
export type { RoomDevice } from './device-rooms';
export { createTailnet } from './tailscale';
export { TAILSCALE_ENVIRONMENT } from './tailscale-cli';
export type { DeviceCallsArea } from './device-calls';
export type { CardDeps } from './call-card';
export { SETTING_KEYS, type RemoteSettings, type RemoteValues } from './settings';
