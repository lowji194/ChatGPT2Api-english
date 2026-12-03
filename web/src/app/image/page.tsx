"use client";

import { useEffect } from "react";
import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";

import { useAuthGuard } from "@/lib/use-auth-guard";

import { ImageWorkspace } from "./image-workspace";

export default function ImagePage() {
  const router = useRouter();
  const { isCheckingAuth, session } = useAuthGuard();

  useEffect(() => {
    if (!isCheckingAuth && session?.role === "admin") {
      router.replace("/debug?mode=image");
    }
  }, [isCheckingAuth, session, router]);

  if (isCheckingAuth || !session || session.role === "admin") {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return <ImageWorkspace isAdmin={false} />;
}
