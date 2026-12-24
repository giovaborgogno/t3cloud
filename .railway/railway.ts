import { defineRailway, github, postgres, project, service } from "railway/iac";

export default defineRailway(() => {
  const region = "us-west2";
  const database = postgres("Postgres", { region, volume: { region } });
  const berth = service("berth", {
    source: github("giovaborgogno/t3cloud", { branch: "main" }),
    build: { builder: "DOCKERFILE", dockerfilePath: "Dockerfile" },
    regions: { [region]: 1 },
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
      BERTH_SIGNUP: "closed",
      BERTH_PERSONAL_PROVIDERS: "1",
    },
  });
  return project("berth", {
    resources: [database, berth],
    variables: {
      ignore: [
        "berth/BERTH_ALLOWED_EMAILS",
        "berth/GITHUB_CLIENT_ID",
        "berth/GITHUB_CLIENT_SECRET",
        "berth/BERTH_GITHUB_APP_VISIBILITY",
        "berth/BERTH_GITHUB_APP_CLIENT_ID",
        "berth/BERTH_GITHUB_APP_CLIENT_SECRET",
        "berth/BERTH_GITHUB_APP_PRIVATE_KEY",
      ],
    },
  });
});
