import type { Metadata } from "next";

import { PostsView } from "./view";

export const metadata: Metadata = { title: "Посты" };

export default function PostsPage() {
  return <PostsView />;
}
