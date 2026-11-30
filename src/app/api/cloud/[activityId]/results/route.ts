import {
  getActivityTalkAccess,
  requiredTalkIdParam,
} from "@/lib/activities/results-access";
import { loadCloudResults } from "@/lib/activities/cloud-results";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ activityId: string }> },
) {
  const { activityId } = await params;
  const talkId = requiredTalkIdParam(request);
  if (!talkId) {
    return Response.json(
      { error: "A talkId query parameter is required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  const access = await getActivityTalkAccess(talkId, activityId);
  if (!access) {
    return Response.json(
      { error: "Join this talk to view results." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const results = await loadCloudResults(activityId, access);
  if (!results || results.activity.status === "ready") {
    return Response.json(
      { error: "Activity not found." },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (results.needsVote) {
    return Response.json(
      { error: "Submit an idea before viewing results." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  return Response.json(results, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
