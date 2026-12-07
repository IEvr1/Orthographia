import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Analytics } from "@vercel/analytics/react";
import { ClerkProvider } from "@clerk/clerk-react";
import { captureAttribution } from "./lib/marketing/attribution";
import App from "./App";
import { ContactPage } from "./pages/ContactPage";
import { PrivacyPage } from "./pages/PrivacyPage";
import { TermsPage } from "./pages/TermsPage";
import "./styles/app.css";

const clerkKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
captureAttribution();
const path = window.location.pathname;

function Root() {
  if (path === "/privacy") return <PrivacyPage />;
  if (path === "/terms") return <TermsPage />;
  if (path === "/contact") return <ContactPage />;
  return <App />;
}

const tree = (
  <StrictMode>
    {clerkKey ? (
      <ClerkProvider publishableKey={clerkKey}>
        <Root />
      </ClerkProvider>
    ) : (
      <Root />
    )}
    <Analytics />
  </StrictMode>
);

createRoot(document.getElementById("root")!).render(tree);
