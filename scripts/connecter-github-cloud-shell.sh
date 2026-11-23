# Copier le bloc entier dans le terminal Google Cloud Shell du propriétaire de WANTED.
bash <<'WANTED_GOOGLE'
set -euo pipefail
p=wanted-9f7b9
n=$(gcloud projects describe "$p" --format='value(projectNumber)')
[[ "$n" == 603655207754 ]]
sa="wanted-deploy@$p.iam.gserviceaccount.com"
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com cloudresourcemanager.googleapis.com --project="$p"
if ! gcloud iam service-accounts describe "$sa" --project="$p" >/dev/null 2>&1; then
  gcloud iam service-accounts create wanted-deploy --display-name='Publication du jeu WANTED' --project="$p"
fi
pool=(--project="$p" --location=global)
if ! gcloud iam workload-identity-pools describe wanted-github "${pool[@]}" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools create wanted-github "${pool[@]}" --display-name='Depot prive WANTED'
fi
provider=("${pool[@]}" --workload-identity-pool=wanted-github)
rules=(--issuer-uri=https://token.actions.githubusercontent.com
  --attribute-mapping='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id'
  --attribute-condition="assertion.repository_owner_id=='331737602' && assertion.repository_id=='1468671518' && assertion.ref=='refs/heads/main' && assertion.event_name=='workflow_dispatch' && assertion.workflow_ref=='gkerckhofs-a11y/WANTED/.github/workflows/firebase-production.yml@refs/heads/main'")
if gcloud iam workload-identity-pools providers describe github "${provider[@]}" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers update-oidc github "${provider[@]}" "${rules[@]}"
else
  gcloud iam workload-identity-pools providers create-oidc github "${provider[@]}" "${rules[@]}"
fi
gcloud iam service-accounts add-iam-policy-binding "$sa" --project="$p" --role=roles/iam.workloadIdentityUser --member="principalSet://iam.googleapis.com/projects/$n/locations/global/workloadIdentityPools/wanted-github/attribute.repository_id/1468671518" --condition=None >/dev/null
for role in firebasehosting.admin firebaserules.admin cloudfunctions.admin firebase.viewer serviceusage.serviceUsageConsumer; do
  gcloud projects add-iam-policy-binding "$p" --member="serviceAccount:$sa" --role="roles/$role" --condition=None >/dev/null
done
gcloud iam service-accounts add-iam-policy-binding "$n-compute@developer.gserviceaccount.com" --project="$p" --member="serviceAccount:$sa" --role=roles/iam.serviceAccountUser --condition=None >/dev/null
gcloud iam service-accounts add-iam-policy-binding "$p@appspot.gserviceaccount.com" --project="$p" --member="serviceAccount:$sa" --role=roles/iam.serviceAccountUser --condition=None >/dev/null
echo 'WANTED : autorisation Google configurée pour le workflow de publication.'
WANTED_GOOGLE
