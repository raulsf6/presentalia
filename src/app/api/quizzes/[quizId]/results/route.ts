import { loadQuizResults } from "@/lib/activities/quiz-results";
import {
  getActivityTalkAccess,
  requiredTalkIdParam,
} from "@/lib/activities/results-access";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ quizId: string }> },
) {
  const { quizId } = await params;
  const talkId = requiredTalkIdParam(request);
  if (!talkId) {
    return Response.json(
      { error: "A talkId query parameter is required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  const access = await getActivityTalkAccess(talkId, quizId);
  if (!access) {
    return Response.json(
      { error: "Join this talk to view quiz results." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const search = new URL(request.url).searchParams;
  const projector = search.get("display") === "projector";
  const fresh = search.get("fresh") === "1";
  const results = await loadQuizResults(quizId, access, {
    projector,
    fresh,
  });
  if (!results || results.quiz.status === "ready") {
    return Response.json(
      { error: "Quiz not found." },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (results.needsVote) {
    return Response.json(
      { error: "Vote before viewing quiz results." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  return Response.json(results, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
