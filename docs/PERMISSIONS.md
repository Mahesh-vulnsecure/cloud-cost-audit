# Read-only permissions

cloud-cost-audit only issues **list / describe / get** calls. It never creates, changes, tags,
stops, resizes or deletes anything, and none of the fix commands in a report are executed by the
tool. Two automated tests enforce this: one inspects the source for write verbs, and one records
every call the collectors make against mocked SDK clients and fails on anything that is not a read.

Grant the role to a dedicated identity (a service principal or IAM role) for the duration of the
audit and remove it afterwards.

## Azure

Scope: the subscription being audited.

| Role | Why | Required? |
|---|---|---|
| **Reader** | List disks, snapshots, VMs (with power state), public IPs, load balancers, application gateways, registries, storage accounts, AKS clusters and node pools, Log Analytics workspaces, Azure OpenAI accounts and deployments | Yes |
| **Monitoring Reader** | CPU, request, capacity, node and provisioned-throughput utilisation metrics | Yes (without it, right-sizing and idle detection are skipped) |
| **Log Analytics Reader** | Run one read query against each workspace's `Usage` table to learn daily ingest volume | Optional (log-retention savings are skipped without it) |
| **Container Registry Repository Reader** (or `AcrPull`) | List manifests to measure untagged and stale image storage | Optional (registry findings need it) |
| **Reservations Reader** at tenant level | List reservation orders to see existing commitments | Optional (often needs elevated access: the report says when commitments could not be read) |

Minimal custom role if you prefer a single role instead of Reader plus Monitoring Reader:

```json
{
  "Name": "Cost Audit Reader",
  "IsCustom": true,
  "Description": "Read-only inventory and metrics for cloud-cost-audit",
  "Actions": [
    "Microsoft.Compute/disks/read",
    "Microsoft.Compute/snapshots/read",
    "Microsoft.Compute/virtualMachines/read",
    "Microsoft.Compute/virtualMachines/instanceView/read",
    "Microsoft.Network/publicIPAddresses/read",
    "Microsoft.Network/loadBalancers/read",
    "Microsoft.Network/applicationGateways/read",
    "Microsoft.ContainerRegistry/registries/read",
    "Microsoft.ContainerRegistry/registries/listUsages/read",
    "Microsoft.Storage/storageAccounts/read",
    "Microsoft.Storage/storageAccounts/managementPolicies/read",
    "Microsoft.ContainerService/managedClusters/read",
    "Microsoft.ContainerService/managedClusters/agentPools/read",
    "Microsoft.OperationalInsights/workspaces/read",
    "Microsoft.CognitiveServices/accounts/read",
    "Microsoft.CognitiveServices/accounts/deployments/read",
    "Microsoft.Insights/metrics/read",
    "Microsoft.Insights/metricDefinitions/read"
  ],
  "NotActions": [],
  "AssignableScopes": ["/subscriptions/<subscription-id>"]
}
```

Authentication uses `DefaultAzureCredential` (environment variables, managed identity, Azure CLI
login, etc.). For a client engagement, a short-lived service principal with the role above is the
cleanest option.

## AWS

Attach this policy to a dedicated IAM role or user. Every action is `Describe*`, `List*` or `Get*`;
the policy contains no write action.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CostAuditReadOnly",
      "Effect": "Allow",
      "Action": [
        "ec2:DescribeVolumes",
        "ec2:DescribeSnapshots",
        "ec2:DescribeInstances",
        "ec2:DescribeAddresses",
        "ec2:DescribeReservedInstances",
        "elasticloadbalancing:DescribeLoadBalancers",
        "elasticloadbalancing:DescribeTargetGroups",
        "elasticloadbalancing:DescribeTargetHealth",
        "ecr:DescribeRepositories",
        "ecr:DescribeImages",
        "ecr:GetLifecyclePolicy",
        "s3:ListAllMyBuckets",
        "s3:GetBucketLocation",
        "s3:GetLifecycleConfiguration",
        "cloudwatch:GetMetricStatistics",
        "eks:ListClusters",
        "eks:ListNodegroups",
        "eks:DescribeNodegroup",
        "logs:DescribeLogGroups",
        "bedrock:ListProvisionedModelThroughputs",
        "savingsplans:DescribeSavingsPlans",
        "ce:GetSavingsPlansCoverage"
      ],
      "Resource": "*"
    }
  ]
}
```

The AWS-managed `ViewOnlyAccess` or `ReadOnlyAccess` policies also work but grant far more than
needed (including reading data); prefer the policy above.

Authentication uses the standard AWS credential chain (environment variables, shared profile,
SSO, instance role). Pass `--regions eu-west-1,us-east-1` to choose regions; the default is
`AWS_REGION` or `us-east-1`.

## What the tool does not need

No billing or Cost Explorer data beyond `ce:GetSavingsPlansCoverage`, no access to data inside
storage accounts or buckets, no secrets, no network access to your workloads, and no write access
of any kind.
