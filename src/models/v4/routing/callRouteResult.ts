import { BaseV4Request } from '../baseV4Request';

/**
 * A route from a position to a call, worked out by the Resgrid server's routing provider
 * (GET /Routing/GetCallRoute). The server keeps the provider's keys, so the app needs none.
 */
export interface CallRouteData {
  /** Which provider answered (for example "valhalla", "mapbox", "osrm" or "estimate"). */
  Provider: string | null;
  /** Credit line the provider asks to be shown with the route. */
  Attribution: string | null;
  DistanceMeters: number;
  DurationSeconds: number;
  TypicalDurationSeconds: number | null;
  IsTrafficAware: boolean;
  /** True when the server had no road route and returned a straight-line estimate. */
  IsEstimate: boolean;
  /** The route line as a GeoJSON LineString, as a string. */
  Geometry: string | null;
  NavigationAvailable: boolean;
  ExpiresUtc: string | null;
}

export class GetCallRouteResult extends BaseV4Request {
  public Data: CallRouteData | null = null;
}
