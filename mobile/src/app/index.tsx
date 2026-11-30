import { router } from "expo-router";
import { useRef, useState } from "react";

import { NewJobForm } from "@/features/home/NewJobForm";
import { RecentJobs, type RecentJobsHandle } from "@/features/home/RecentJobs";
import { accountFeaturesConfigured } from "@/lib/config";
import { Button } from "@/ui/components";
import { Page } from "@/ui/Shell";
import { SignedOutWelcome } from "@/ui/Welcome";

// Home (Home.tsx): the New Clips form above the Recent Jobs.
export default function HomeScreen() {
  const list = useRef<RecentJobsHandle>(null);
  const [refreshing, setRefreshing] = useState(false);

  // A build without the account's configuration still opens: it offers only the on-device render.
  if (!accountFeaturesConfigured) {
    return (
      <SignedOutWelcome>
        <Button variant="primary" onPress={() => router.push("/local-render")}>
          Buka Local Render
        </Button>
      </SignedOutWelcome>
    );
  }

  return (
    <Page
      refreshing={refreshing}
      onRefresh={() => {
        setRefreshing(true);
        void list.current?.refresh().finally(() => setRefreshing(false));
      }}
      onEndReached={() => list.current?.endReached()}
    >
      <NewJobForm />
      <RecentJobs ref={list} />
    </Page>
  );
}
