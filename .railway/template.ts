import { defineRailway, github, postgres, project, service } from "railway/iac";

export default defineRailway(() => {
  const database = postgres("Postgres");
  const t3cloud = service("t3cloud", {
    source: github("giovaborgogno/t3cloud", { branch: "main" }),
    build: { builder: "DOCKERFILE", dockerfilePath: "Dockerfile" },
    deploy: {
      healthcheckPath: "/healthz",
      healthcheckTimeout: 120,
      overlapSeconds: 0,
      drainingSeconds: 30,
      restartPolicyType: "ON_FAILURE",
    },
    env: {
      PORT: "8787",
      DATABASE_URL: database.env.DATABASE_URL,
      BERTH_URL: "https://${{RAILWAY_PUBLIC_DOMAIN}}",
      BERTH_MASTER_KEY: { generator: "${{secret(64)}}" },
      BERTH_ALLOWED_EMAILS: "you@example.com",
      BERTH_PASSWORD_LOGIN: "1",
      BERTH_SIGNUP: "closed",
      BERTH_PERSONAL_PROVIDERS: "1",
    },
  });
  return project("t3cloud", { resources: [database, t3cloud] });
});
