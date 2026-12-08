import { respondToFeed } from "../response";

export function GET(request: Request) {
  return respondToFeed(request, "partner");
}
