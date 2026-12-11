import { randomUUID } from "node:crypto";
import { transaction } from "./transaction.js";
import { callError } from "./call-errors.js";

export async function organizationRole(
  db,
  userId,
  organizationId,
  ownerOnly = false,
) {
  const member = (
    await db.query(
      "SELECT role FROM organization_members WHERE organization_id=$1 AND user_id=$2",
      [organizationId, userId],
    )
  ).rows[0];
  if (!member || (ownerOnly && member.role !== "owner"))
    throw callError(
      403,
      "You do not have permission in this workspace.",
      "forbidden",
    );
  return member.role;
}

export function createOrganizationStore(db) {
  return {
    async listOrganizations(userId) {
      return (
        await db.query(
          "SELECT o.id,o.name,o.owner_id,m.role,m.department FROM organizations o JOIN organization_members m ON m.organization_id=o.id WHERE m.user_id=$1 ORDER BY o.created_at",
          [userId],
        )
      ).rows;
    },
    async createOrganization(userId, name) {
      return transaction(db, async (tx) => {
        const id = randomUUID();
        await tx.query(
          "INSERT INTO organizations(id,name,owner_id) VALUES($1,$2,$3)",
          [id, name, userId],
        );
        await tx.query(
          "INSERT INTO organization_members(organization_id,user_id,role) VALUES($1,$2,'owner')",
          [id, userId],
        );
        return { id, name, role: "owner", owner_id: userId };
      });
    },
    async organizationRole(userId, id, ownerOnly = false) {
      return organizationRole(db, userId, id, ownerOnly);
    },
    async listOrganizationMembers(userId, id) {
      await organizationRole(db, userId, id);
      return (
        await db.query(
          "SELECT u.id,u.name,u.email,m.role,m.department FROM organization_members m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 ORDER BY m.created_at",
          [id],
        )
      ).rows;
    },
    async addOrganizationMember(
      userId,
      id,
      email,
      department = "customer_support",
    ) {
      return transaction(db, async (tx) => {
        await organizationRole(tx, userId, id, true);
        const user = (
          await tx.query("SELECT id,name,email FROM users WHERE email=$1", [
            email.toLowerCase(),
          ])
        ).rows[0];
        if (!user)
          throw callError(
            404,
            "This teammate needs an existing MetaMate account.",
            "not_found",
          );
        const row = (
          await tx.query(
            "INSERT INTO organization_members(organization_id,user_id,role,department) VALUES($1,$2,'support',$3) ON CONFLICT(organization_id,user_id) DO UPDATE SET department=CASE WHEN organization_members.role='owner' THEN organization_members.department ELSE $3 END RETURNING role,department",
            [id, user.id, department],
          )
        ).rows[0];
        return { ...user, role: row.role, department: row.department };
      });
    },
    async publishAgent(
      userId,
      organizationId,
      {
        productId,
        name,
        description,
        published,
        supportDepartment = "customer_support",
      },
    ) {
      return transaction(db, async (tx) => {
        await organizationRole(tx, userId, organizationId, true);
        const product = (
          await tx.query(
            "SELECT * FROM products WHERE id=$1 AND user_id=$2 FOR UPDATE",
            [productId, userId],
          )
        ).rows[0];
        if (!product || product.status !== "ready")
          throw callError(
            404,
            "Choose one of your successfully discovered products.",
            "not_found",
          );
        if (
          product.organization_id &&
          product.organization_id !== organizationId
        )
          throw callError(
            409,
            "This product already belongs to another workspace.",
          );
        await tx.query("UPDATE products SET organization_id=$2 WHERE id=$1", [
          productId,
          organizationId,
        ]);
        return (
          await tx.query(
            "INSERT INTO ai_agents(id,organization_id,product_id,name,description,published,created_by,support_department) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",
            [
              randomUUID(),
              organizationId,
              productId,
              name,
              description,
              published,
              userId,
              supportDepartment,
            ],
          )
        ).rows[0];
      });
    },
    async updateAgentPublication(userId, id, published) {
      return transaction(db, async (tx) => {
        const agent = (
          await tx.query("SELECT * FROM ai_agents WHERE id=$1 FOR UPDATE", [id])
        ).rows[0];
        if (!agent) throw callError(404, "Agent not found.", "not_found");
        await organizationRole(tx, userId, agent.organization_id, true);
        return (
          await tx.query(
            "UPDATE ai_agents SET published=$2,updated_at=now() WHERE id=$1 RETURNING *",
            [id, published],
          )
        ).rows[0];
      });
    },
    async listOrganizationAgents(userId, id) {
      await organizationRole(db, userId, id);
      return (
        await db.query(
          "SELECT a.*,p.name AS product_name,p.url AS product_url FROM ai_agents a JOIN products p ON p.id=a.product_id WHERE a.organization_id=$1 ORDER BY a.created_at DESC",
          [id],
        )
      ).rows;
    },
    async listPublishedAgents() {
      return (
        await db.query(
          "SELECT a.id,a.name,a.description,a.organization_id,o.name AS organization_name,p.name AS product_name,p.url AS product_url FROM ai_agents a JOIN organizations o ON o.id=a.organization_id JOIN products p ON p.id=a.product_id AND p.organization_id=a.organization_id WHERE a.published=true AND p.status='ready' ORDER BY a.created_at DESC LIMIT 100",
        )
      ).rows;
    },
  };
}
