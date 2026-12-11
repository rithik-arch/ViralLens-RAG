import type { Metadata } from "next";
import { AccountForm } from "../account-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { registered, expired } = await searchParams;
  return <AccountForm mode="login" registered={registered === "1"} expired={expired === "1"} />;
}
