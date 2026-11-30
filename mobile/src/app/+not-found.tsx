import { Link } from "expo-router";

import { Panel, T } from "@/ui/components";
import { Page } from "@/ui/Shell";

// NotFound.tsx.
export default function NotFoundScreen() {
  return (
    <Page>
      <Panel>
        <T size="xl" weight="600" role="header">
          Page not found
        </T>
        <Link href="/" style={{ marginTop: 12 }}>
          <T tone="accent">Back to the Jobs</T>
        </Link>
      </Panel>
    </Page>
  );
}
