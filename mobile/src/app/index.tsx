import { useRef, useState } from "react";

import { NewJobForm } from "@/features/home/NewJobForm";
import { RecentJobs, type RecentJobsHandle } from "@/features/home/RecentJobs";
import { Page } from "@/ui/Shell";

// Home (Home.tsx): the New Clips form above the Recent Jobs.
export default function HomeScreen() {
  const list = useRef<RecentJobsHandle>(null);
  const [refreshing, setRefreshing] = useState(false);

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
