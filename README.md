# Dupla Reads

Site de clube do livro para duas pessoas: estante compartilhada, sorteador, leitura atual com anotações e avaliações, retrospectivas.
Node + Express + SQLite. Login só para as duas contas definidas nas variáveis de ambiente (não existe cadastro).

## Rodar no computador
1. Instale o Node 20 ou mais novo.
2. `npm install`
3. Copie `.env.example` para `.env` e preencha e-mails e senhas das duas.
4. `npm run dev` e abra http://localhost:3000

## Colocar no ar (exemplo: Railway ou Render, com disco persistente)
1. Suba esta pasta para um repositório privado no GitHub.
2. Crie um serviço web a partir do repositório (o `Dockerfile` já está pronto).
3. Cadastre as variáveis do `.env.example` no painel (use `DATA_DIR=/data`).
4. Crie um **volume/disco persistente** montado em `/data`. Sem ele o banco some a cada deploy.
5. Abra o endereço gerado e entre com os e-mails e senhas que você definiu.

Backup: copie o arquivo `duplareads.db` da pasta de dados de tempos em tempos.
