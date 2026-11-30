# Infraestrutura AWS (CloudFormation) — Fábrica de Software TEGRA

Templates que implementam a *Proposta de Arquitetura Corporativa* (20/10/2026):
frontend Flutter em **S3 + CloudFront**, API Node.js em **ECS Fargate**, banco em
**RDS PostgreSQL**, segredos no **Secrets Manager**, deploy pelo **GitHub Actions
via OIDC** e, como visão de futuro, **SQS + workers Fargate** para as rotinas de IA.

> Nada aqui foi implantado ainda. Os arquivos só descrevem a infraestrutura.

## Arquitetura

```
Usuário ──HTTPS──► CloudFront ──┬── /*      ──► S3 (site Flutter, privado via OAC)
                                └── /api/*  ──► ALB (subredes públicas)
                                                 │
                                                 ▼
                                   ECS Fargate - API (subredes privadas, 2 AZs)
                                     │        │            │
                       Secrets Manager   RDS PostgreSQL   NAT ──► Claude, Firebase, Google
                                         (subredes de dados, Multi-AZ)
                                     │
                                     └─(futuro)─► SQS ──► ECS Fargate - workers de IA
```

## Stacks e ordem de criação

Cada stack exporta valores (`<Projeto>-<Ambiente>-...`) que as seguintes importam.
Use sempre o nome `<Projeto>-<Ambiente>-<parte>`: o papel do CI/CD depende disso.

| # | Arquivo | Stack (produção) | O que cria |
|---|---|---|---|
| 1 | `01-rede.yml` | `fabrica-software-producao-rede` | VPC, 6 subredes em 2 AZs, NAT, endpoint S3, security groups |
| 2 | `02-banco.yml` | `fabrica-software-producao-banco` | RDS PostgreSQL criptografado, Multi-AZ, backups, senha no Secrets Manager |
| 3 | `03-segredos.yml` | `fabrica-software-producao-segredos` | `JWT_SECRET` gerado + segredo com as chaves externas |
| 4 | `04-ecr.yml` | `fabrica-software-producao-ecr` | Repositório de imagens (tags imutáveis, scan, limpeza) |
| 5 | `05-backend.yml` | `fabrica-software-producao-backend` | Cluster ECS, serviço Fargate, ALB, auto-scaling, logs, alarmes |
| 6 | `06-frontend.yml` | `fabrica-software-producao-frontend` | Bucket S3 privado + CloudFront (site e `/api/*`) |
| 7 | `07-cicd-github.yml` | `fabrica-software-producao-cicd` | Provedor OIDC e papéis do GitHub Actions |
| 8 | `08-workers-ia.yml` | `fabrica-software-producao-workers-ia` | Fila SQS + DLQ (e workers quando existirem) |

Para um espelho de **homologação**, repita tudo com `Ambiente=homologacao`, outra
faixa de rede (`CidrVpc=10.30.0.0/16`), `NatGatewayPorZona=false` e `MultiAz=false`.

## Passo a passo (primeira vez)

Pré-requisitos: AWS CLI v2 configurado com um usuário administrador, Docker e a
região escolhida (ex. `sa-east-1`). Os comandos abaixo são para PowerShell.

```powershell
$P = "fabrica-software"; $A = "producao"; $R = "sa-east-1"
$DIR = "infra/cloudformation"
```

**1. Validar os templates** (opcional, sem custo)

```powershell
pip install cfn-lint
cfn-lint --regions $R -- infra/cloudformation/*.yml
```

**2. Rede, banco, segredos e ECR**

```powershell
aws cloudformation deploy --region $R --stack-name "$P-$A-rede"     --template-file "$DIR/01-rede.yml"     --parameter-overrides Projeto=$P Ambiente=$A
aws cloudformation deploy --region $R --stack-name "$P-$A-banco"    --template-file "$DIR/02-banco.yml"    --parameter-overrides Projeto=$P Ambiente=$A
aws cloudformation deploy --region $R --stack-name "$P-$A-segredos" --template-file "$DIR/03-segredos.yml" --parameter-overrides Projeto=$P Ambiente=$A
aws cloudformation deploy --region $R --stack-name "$P-$A-ecr"      --template-file "$DIR/04-ecr.yml"      --parameter-overrides Projeto=$P Ambiente=$A
```

O banco leva de 10 a 20 minutos para ficar pronto.

**3. Preencher os segredos da aplicação**

Monte um `segredos-app.json` local (fora do Git!) com as mesmas chaves do `.env`
(`Claude_API`, `FIREBASE_*`, `GOOGLE_*`, `GITHUB_*`) e grave:

```powershell
aws secretsmanager put-secret-value --region $R --secret-id "$P/$A/app" --secret-string file://segredos-app.json
Remove-Item segredos-app.json
```

`JWT_SECRET` e a senha do banco já foram gerados pela AWS e ninguém precisa vê-los.

**4. Publicar a primeira imagem da API**

```powershell
$CONTA = aws sts get-caller-identity --query Account --output text
$REPO  = "$CONTA.dkr.ecr.$R.amazonaws.com/$P-api-$A"
$TAG   = git rev-parse --short HEAD
aws ecr get-login-password --region $R | docker login --username AWS --password-stdin "$CONTA.dkr.ecr.$R.amazonaws.com"
docker build -t "${REPO}:$TAG" .
docker push "${REPO}:$TAG"
```

**5. Backend (ECS Fargate + ALB)**

```powershell
aws cloudformation deploy --region $R --stack-name "$P-$A-backend" --template-file "$DIR/05-backend.yml" --capabilities CAPABILITY_IAM --parameter-overrides Projeto=$P Ambiente=$A TagImagem=$TAG EmailAlertas=equipe@exemplo.com
```

**6. Criar as tabelas no RDS** (tarefa avulsa com a mesma imagem)

O banco não é acessível pela internet. O `db/apply-schema.js` roda dentro da VPC:

```powershell
$SUB = aws cloudformation list-exports --region $R --query "Exports[?Name=='$P-$A-SubredesApp'].Value" --output text
$SG  = aws cloudformation list-exports --region $R --query "Exports[?Name=='$P-$A-SgApi'].Value" --output text
aws ecs run-task --region $R --cluster "$P-$A" --launch-type FARGATE --task-definition "$P-$A-api" `
  --network-configuration "awsvpcConfiguration={subnets=[$SUB],securityGroups=[$SG],assignPublicIp=DISABLED}" `
  --overrides '{\"containerOverrides\":[{\"name\":\"api\",\"command\":[\"node\",\"db/apply-schema.js\"]}]}'
```

**7. Frontend (S3 + CloudFront) e CI/CD**

```powershell
aws cloudformation deploy --region $R --stack-name "$P-$A-frontend" --template-file "$DIR/06-frontend.yml" --parameter-overrides Projeto=$P Ambiente=$A
aws cloudformation deploy --region $R --stack-name "$P-$A-cicd"     --template-file "$DIR/07-cicd-github.yml" --capabilities CAPABILITY_NAMED_IAM --parameter-overrides Projeto=$P Ambiente=$A
```

Se a conta já tiver o provedor OIDC do GitHub (a da TEGRA provavelmente tem), passe
`ArnProvedorOidcExistente=arn:aws:iam::<conta>:oidc-provider/token.actions.githubusercontent.com`.

**8. (Futuro) Fila de IA**

```powershell
aws cloudformation deploy --region $R --stack-name "$P-$A-workers-ia" --template-file "$DIR/08-workers-ia.yml" --capabilities CAPABILITY_IAM --parameter-overrides Projeto=$P Ambiente=$A
```

Depois, passe a saída `UrlFilaIa` para a stack 05 (`UrlFilaIa=...`). Quando o
`worker.js` existir, atualize com `WorkersAtivos=true TagImagem=<tag>`.

## Como o pipeline vai fazer o deploy

**Backend**: o workflow assume `PapelGithubBackendArn` com
`aws-actions/configure-aws-credentials` (permissão `id-token: write`) e então:

1. publica a imagem `:<sha>` no ECR;
2. atualiza a stack com a nova tag e espera o serviço estabilizar:

   ```
   aws cloudformation deploy --stack-name fabrica-software-producao-backend \
     --template-file infra/cloudformation/05-backend.yml \
     --role-arn <PapelCloudFormationBackendArn> --capabilities CAPABILITY_IAM \
     --parameter-overrides TagImagem=<sha>
   ```

Toda versão em produção passa pelo CloudFormation, então o histórico da stack é a
trilha de auditoria. Se a nova versão não subir, o *circuit breaker* do ECS volta
sozinho para a anterior.

**Frontend**: o workflow assume `PapelGithubFrontendArn` e executa:

```
flutter build web --release
aws s3 sync build/web s3://<BucketSite> --delete
aws cloudfront create-invalidation --distribution-id <DistribuicaoId> --paths "/*"
```

## Testar no AWS Academy Learner Lab

A conta do Learner Lab é limitada. Ela não deixa criar papéis IAM nem o provedor
OIDC, bloqueia o CloudFront e só libera
`us-east-1`/`us-west-2`. Os templates têm parâmetros para isso:

| Stack | Parâmetros para o Learner Lab |
|---|---|
| 01-rede | `NatGatewayPorZona=false` |
| 02-banco | `MultiAz=false ClasseInstancia=db.t4g.micro RetencaoBackupDias=1` |
| 05-backend | `PapelExistenteArn=arn:aws:iam::<conta>:role/LabRole QuantidadeMinima=1 QuantidadeMaxima=2` |
| 06-frontend | `ContaRestrita=true` (sem CloudFront: site S3 público em HTTP chamando o ALB direto; **nunca em produção**) |
| 07-cicd-github | não roda (não há permissão de IAM) |
| 08-workers-ia | `PapelExistenteArn=...LabRole` |

As credenciais ficam em **AWS Details → AWS CLI → Show**: copie o bloco
`[default]` para `%USERPROFILE%\.aws\credentials`. Elas expiram quando a sessão do
lab termina, por volta de 4 h.

Se a primeira criação do cluster ECS falhar com *"Unable to assume the service
linked role"*, é a conta usando o ECS pela primeira vez. Apague a stack
05 (que fica em `ROLLBACK_COMPLETE`) e rode de novo.

Ao terminar, apague as stacks na ordem inversa. O orçamento do lab é limitado e
NAT, ALB e RDS cobram por hora. Apague também o bucket, a imagem no ECR e os
segredos, que são mantidos (`Retain`) de propósito.

## Pontos de atenção

- **URL da API no Flutter.** Hoje `baseUrl` está fixo em `http://localhost:3000/api`
  (em `lib/config/api_config.dart`, `lib/services/api_config.dart` e
  `lib/utils/api_constants.dart`). Para produção, ele precisa virar a saída `UrlApi`
  da stack 06 (`https://<cloudfront>/api`), de preferência via
  `--dart-define=API_URL=...` no build.
- **Timeout das rotas de IA.** O ALB espera até 300 s, mas o CloudFront espera só
  60 s pela origem (dá para pedir até 180 s à AWS). Hoje a geração de requisitos
  leva cerca de 2 min, então pelo CloudFront ela vai estourar. A solução
  definitiva é a fila da stack 08. Até lá, há duas saídas: pedir o aumento de cota
  ou expor a API num domínio próprio com certificado no ALB (`ArnCertificado`),
  chamando-a direto.
- **TLS com o banco.** O RDS exige conexão criptografada (`rds.force_ssl=1`). A
  API usa `PGSSLMODE=no-verify`: o tráfego é criptografado, mas o certificado da
  AWS não é validado. Para validar, inclua o *bundle* de CA do RDS na imagem e
  configure `ssl.ca` no `db.js`.
- **Health check.** Não existe uma rota `/health`. O ALB considera a API viva
  quando `/api/projetos` responde `401`. Ao criar `/health`, troque
  `CaminhoHealthCheck=/health CodigosHealthCheck=200`.
- **Papel do CloudFormation lembrado.** Depois que o pipeline atualizar a stack 05
  com `--role-arn`, o CloudFormation passa a usar esse papel (restrito) em toda
  atualização da stack. Para mudanças estruturais, um administrador deve passar um
  `--role-arn` com mais permissões.
- **Senha do banco.** Não há rotação automática, porque a API lê o segredo só ao
  iniciar. Se rotacionar, rode `aws ecs update-service --force-new-deployment`.
- **Workers.** A stack 08 só injeta banco e `Claude_API` no worker. Se ele
  reaproveitar `config/env.js`, que exige Firebase e JWT ao carregar, acrescente
  esses segredos na definição da tarefa do worker.
- **Custos que mais pesam:** NAT Gateway (×2 em produção), RDS Multi-AZ e ALB
  ficam ligados 24 h. Em homologação, use `NatGatewayPorZona=false`,
  `MultiAz=false` e `QuantidadeMinima=1`.
