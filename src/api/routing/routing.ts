import { type GetCallRouteResult } from '@/models/v4/routing/callRouteResult';

import { createApiEndpoint } from '../common/client';

// ZX70 build: the rig map's route line, distance and drive time come from the Resgrid server's own
// routing (its provider keys stay on the server). Not cached: the route depends on where the rig is.
const getCallRouteApi = createApiEndpoint('/Routing/GetCallRoute');

export interface CallRouteRequest {
  callId: string | number;
  latitude: number;
  longitude: number;
  heading?: number | null;
  unitId?: string | number | null;
}

export const getCallRoute = async (request: CallRouteRequest, signal?: AbortSignal) => {
  const params: Record<string, unknown> = {
    callId: request.callId,
    latitude: request.latitude,
    longitude: request.longitude,
    navigation: false,
    metric: false,
  };
  if (typeof request.heading === 'number' && Number.isFinite(request.heading) && request.heading >= 0) {
    params.heading = Math.round(request.heading);
  }
  const unitId = request.unitId != null ? parseInt(String(request.unitId), 10) : NaN;
  if (Number.isFinite(unitId) && unitId > 0) {
    params.unitId = unitId;
  }
  const response = await getCallRouteApi.get<GetCallRouteResult>(params, signal);
  return response.data;
};
