import { RTIRequest } from "./rti-request.model";
import { RTIResponse } from "./rti-response.model";

export interface IRTIService {
  /**
   * Send request to RTI
   * @param payload
   * @param timeoutMs upper limit for this call, when less time is left than the configured timeout
   */
  callRTI(payload: RTIRequest, timeoutMs?: number): Promise<RTIResponse>;
}
