import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { BackLink } from "@/components/BackLink";
import { CloudForm } from "@/components/CloudForm";
import { I18nProvider } from "@/components/I18nProvider";
import { PageSkeleton } from "@/components/PageSkeleton";
import { getSessionUser } from "@/lib/auth/auth";
import { getLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translate";

export default function NewInventoryCloudPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <NewInventoryCloudContent />
    </Suspense>
  );
}

async function NewInventoryCloudContent() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/login");
  }
  if (user.role === "attendee") {
    notFound();
  }

  const locale = await getLocale();
  const t = createTranslator(locale);

  return (
    <I18nProvider locale={locale}>
      <main className="mx-auto w-full max-w-lg px-6 py-12">
        <div className="mb-8 flex items-center justify-between gap-4">
          <h1 className="font-display text-ink text-2xl">
            {t("activities.newCloud")}
          </h1>
          <BackLink href="/activities/new" label={t("activities.back")} />
        </div>
        <div className="card p-6">
          <CloudForm />
        </div>
      </main>
    </I18nProvider>
  );
}
