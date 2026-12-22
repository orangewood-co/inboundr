import { Fragment } from "react";
import {
  Body,
  Button,
  Column,
  Container,
  Head,
  Heading,
  Html,
  Img,
  Preview,
  Row,
  Section,
  Tailwind,
  Text,
} from "react-email";
import { barebonesBoxedTailwindConfig } from "./theme";
import { BarebonesFonts } from "./theme-fonts";

interface NdaSignatureRequestEmailProps {
  organizationName: string;
  senderName: string;
  senderEmail?: string | null;
  signerName: string;
  ndaTitle: string;
  reference: string;
  message?: string | null;
  signingUrl: string;
  expiresAt?: string | null;
  isReminder?: boolean;
  companyName?: string;
}

/** Renders user-entered text with its line breaks kept in both HTML and plain text. */
function MultilineText({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return (
    <>
      {lines.map((line, index) => (
        <Fragment key={index}>
          {index > 0 ? <br /> : null}
          {line}
        </Fragment>
      ))}
    </>
  );
}

export function NdaSignatureRequestEmail({
  organizationName,
  senderName,
  senderEmail,
  signerName,
  ndaTitle,
  reference,
  message,
  signingUrl,
  expiresAt,
  isReminder = false,
  companyName = "Inboundr.co",
}: NdaSignatureRequestEmailProps) {
  const orgName = organizationName?.trim() || "";
  const sender = senderName?.trim() || orgName || "Someone";
  // The caller falls back to the organization name for the sender, so avoid "Acme from Acme".
  const from = orgName && orgName !== sender ? `${sender} from ${orgName}` : sender;
  const greeting = signerName?.trim() ? `Hi ${signerName.trim()},` : "Hi,";
  const ref = reference?.trim();
  const note = message?.trim();
  const replyEmail = senderEmail?.trim();
  const deadline = expiresAt?.trim();

  const preview = isReminder
    ? `Reminder: ${sender} is waiting for your signature on ${ndaTitle}`
    : `${sender} sent you ${ndaTitle} to sign`;

  return (
    <Tailwind config={barebonesBoxedTailwindConfig}>
      <Html lang="en">
        <Head>
          <BarebonesFonts />
        </Head>

        <Body className="bg-bg-2 m-0 text-center font-sans">
          <Preview>{preview}</Preview>
          <Container className="mobile:mt-0 mx-auto mt-8 w-full max-w-[640px]">
            <Section>
              <Section className="bg-bg mobile:px-2 px-6 py-4">
                <Section className="mb-3 px-6">
                  <Row>
                    <Column className="w-1/2 py-[7px] align-middle">
                      <Img
                        src="https://inboundr.co/logo-black.png"
                        alt=""
                        width={140}
                        className="block"
                      />
                    </Column>
                    <Column align="right" className="w-1/2 py-[7px] align-middle">
                      <Text className="font-13 m-0 text-right font-sans">
                        <span className="text-fg-3">{companyName}</span>
                      </Text>
                    </Column>
                  </Row>
                </Section>

                <Section className="bg-bg-2 mobile:px-6 mobile:py-12 rounded-[8px] px-[40px] py-[64px] text-center">
                  <Img
                    src="https://inboundr.co/mark-black.png"
                    alt="Logo"
                    width={48}
                    className="mx-auto mb-5 block"
                  />
                  <Heading as="h1" className="font-28 text-fg m-0 font-sans">
                    {isReminder
                      ? "Reminder: your signature is still needed"
                      : `${sender} sent you a document to sign`}
                  </Heading>
                  <Text className="font-16 text-fg-2 mx-auto mt-6 mb-0 max-w-[420px] text-center font-sans">
                    {greeting}{" "}
                    {isReminder
                      ? `${from} is still waiting for your signature on `
                      : `${from} has asked you to review and sign `}
                    <strong>{ndaTitle}</strong>
                    {ref ? ` (${ref})` : ""}.
                  </Text>

                  {note ? (
                    <Section className="mx-auto mt-6 max-w-[420px] rounded-lg bg-bg px-5 py-4 text-left">
                      <Text className="font-13 text-fg m-0 font-sans">
                        <strong>Message from {sender}</strong>
                      </Text>
                      <Text className="font-13 text-fg-2 mt-3 mb-0 font-sans">
                        <MultilineText text={note} />
                      </Text>
                    </Section>
                  ) : null}

                  <Section className="mt-8 mb-6 text-center">
                    <Button
                      href={signingUrl}
                      className="bg-fg font-16 text-fg-inverted inline-block rounded-lg px-7 py-4 text-center font-sans leading-6"
                    >
                      Review and Sign
                    </Button>
                  </Section>

                  <Text className="font-13 text-fg-2 mx-auto mt-0 mb-0 max-w-[420px] text-center font-sans">
                    {deadline ? (
                      <>
                        Please sign by <strong>{deadline}</strong>.{" "}
                      </>
                    ) : null}
                    No account is needed to review and sign.
                  </Text>

                  <Text className="font-13 text-fg-3 mx-auto mt-8 mb-0 max-w-[420px] text-center font-sans">
                    If the button does not work, copy and paste this URL into your browser:
                    <br />
                    {signingUrl}
                  </Text>

                  <Section className="mx-auto mt-6 max-w-[420px] rounded-lg bg-bg px-5 py-4 text-left">
                    <Text className="font-13 text-fg-2 m-0 font-sans">
                      This link is personal to you. Please do not forward this email, as anyone
                      with the link could sign on your behalf.
                    </Text>
                    <Text className="font-13 text-fg-2 mt-2 mb-0 font-sans">
                      {replyEmail
                        ? `If you were not expecting this document, you can ignore this email or reply to ${sender} at ${replyEmail}.`
                        : "If you were not expecting this document, you can safely ignore this email."}
                    </Text>
                  </Section>
                </Section>

                <Section className="bg-bg">
                  <Row>
                    <Column className="px-6 py-10 text-center">
                      <Text className="font-13 text-fg-3 mx-auto mt-0 mb-8 max-w-[280px] text-center font-sans">
                        Turn inbound into revenue.
                      </Text>
                      <Text className="font-11 text-fg-3 mt-4 mb-5 text-center font-sans">
                        Second Floor, A-48, Sector-67, Noida, Gautam Buddha Nagar
                        <br />
                        Uttar Pradesh, 201301
                      </Text>
                    </Column>
                  </Row>
                </Section>
              </Section>
            </Section>
          </Container>
        </Body>
      </Html>
    </Tailwind>
  );
}

NdaSignatureRequestEmail.PreviewProps = {
  expiresAt: "24 Dec 2026",
  isReminder: false,
  message:
    "Hi Priya,\n\nPlease review and sign the mutual NDA before our call on Monday.\n\nThanks,\nRahul",
  ndaTitle: "Mutual Non-Disclosure Agreement",
  organizationName: "Acme",
  reference: "NDA-2026-0007",
  senderEmail: "rahul@acme.com",
  senderName: "Rahul Mehta",
  signerName: "Priya Sharma",
  signingUrl: "https://embed.example.com/sign/3f9c2a7b1e4d",
} satisfies NdaSignatureRequestEmailProps;

export default NdaSignatureRequestEmail;
